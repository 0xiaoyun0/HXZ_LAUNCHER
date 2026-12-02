using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Diagnostics;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;

// This trusted broker runs one JVM. Neither the Java source nor its output
// is interpreted by the broker. The child gets no network capability or handles
// to the launcher's files. Its Job is assigned before the first instruction.
internal static class TrialBox {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Startup {
        public int cb; public IntPtr reserved, desktop, title;
        public int x,y,w,h,cols,rows,fill,flags; public short show,reserved2;
        public IntPtr reservedPtr,input,output,error,attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Pi { public IntPtr process,thread; public int pid,tid; }
    [StructLayout(LayoutKind.Sequential)]
    struct Cap { public IntPtr sid,caps; public uint count,reserved; }
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long procTime,jobTime; public uint flags; public UIntPtr minWorking,maxWorking;
        public uint active; public UIntPtr affinity; public uint priority,scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public BasicLimits basic; public ulong readOps,writeOps,otherOps,readBytes,writeBytes,otherBytes;
        public UIntPtr processMemory,jobMemory,peakProcess,peakJob;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting {
        public long user,kernel,periodUser,periodKernel;
        public uint faults,total,active,terminated;
        public ulong reads,writes,other,readBytes,writeBytes,otherBytes;
    }
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr caps,uint count,out IntPtr sid);
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref IntPtr size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr data,IntPtr size,IntPtr prev,IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcess(string exe,StringBuilder args,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref Startup start,out Pi pi);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attr,string name);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int type,ref ExtendedLimits limits,uint size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int type,out Accounting info,uint size,IntPtr returned);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr proc);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr proc,uint status);
    [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr proc,out int result);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool DefineDosDevice(uint flags,string name,string target);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint QueryDosDevice(string name,StringBuilder target,int max);
    delegate bool WindowCallback(IntPtr window, IntPtr unused);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr unused);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window,StringBuilder value,int max);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint desired,out IntPtr token);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetTokenInformation(IntPtr token,int info,out int value,int size,out int returned);

    static void Check(bool ok,string step) { if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error(),step+" ("+Marshal.GetLastWin32Error()+")"); }
    static void Grant(string dir, SecurityIdentifier sid,FileSystemRights rights) {
        var acl=Directory.GetAccessControl(dir);
        acl.AddAccessRule(new FileSystemAccessRule(sid,rights,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
        Directory.SetAccessControl(dir,acl);
    }
    static int Main(string[] a) {
        if(a.Length==2&&a[0]=="private-root"){
            try {
                string p=Path.GetFullPath(a[1]);
                if(!Path.GetFileName(p).StartsWith("hxz-repair-")||Directory.GetFileSystemEntries(p).Length!=0||
                    (File.GetAttributes(p)&FileAttributes.ReparsePoint)!=0)return 126;
                var acl=new DirectorySecurity();acl.SetAccessRuleProtection(true,false);
                foreach(var owner in new[]{WindowsIdentity.GetCurrent().User,new SecurityIdentifier(WellKnownSidType.LocalSystemSid,null)}){
                    acl.AddAccessRule(new FileSystemAccessRule(owner,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow));
                }
                Directory.SetAccessControl(p,acl);return 0;
            } catch(Exception e){Console.Error.WriteLine(e.Message);return 126;}
        }
        if(a.Length!=7)return 126;
        IntPtr sid=IntPtr.Zero,job=IntPtr.Zero,list=IntPtr.Zero,cap=IntPtr.Zero,handles=IntPtr.Zero,token=IntPtr.Zero,deny=IntPtr.Zero;
        Pi pi=new Pi(); bool launched=false,ready=false;
        string name="HXZ.Trial."+Guid.NewGuid().ToString("N"),drive=null,target=null;
        try {
            int hr=CreateAppContainerProfile(name,name,name,IntPtr.Zero,0,out sid);
            if(hr<0)Marshal.ThrowExceptionForHR(hr);
            var principal=new SecurityIdentifier(sid);
            // Java's canonical path lookup lists every ancestor. Give it an ephemeral
            // drive rooted at our scratch folder, without changing any ancestor ACL.
            string root=Directory.GetParent(Path.GetFullPath(a[0])).FullName;
            var rootAcl=Directory.GetAccessControl(root);
            rootAcl.AddAccessRule(new FileSystemAccessRule(principal,FileSystemRights.ReadAndExecute,AccessControlType.Allow));
            Directory.SetAccessControl(root,rootAcl);
            target=@"\??\"+root;
            using(var guard=new Mutex(false,@"Local\HXZ.RepairTrial.Drive")){
                if(!guard.WaitOne(5000))throw new IOException("trial drive busy");
                try{
                    for(char letter='Z';letter>='D';letter--){
                        string d=letter+":";
                        if(QueryDosDevice(d,new StringBuilder(1024),1024)==0 && Marshal.GetLastWin32Error()==2 && DefineDosDevice(9,d,target)){drive=d;break;}
                    }
                }finally{guard.ReleaseMutex();}
            }
            if(drive==null)throw new IOException("no unused trial drive");
            Grant(a[0],principal,FileSystemRights.ReadAndExecute);
            Grant(a[1],principal,FileSystemRights.Modify);
            Startup start=new Startup(); start.cb=Marshal.SizeOf(typeof(Startup));
            start.flags=0x101; start.input=GetStdHandle(-10); start.output=GetStdHandle(-11);start.error=GetStdHandle(-12);
            IntPtr size=IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero,3,0,ref size);
            list=Marshal.AllocHGlobal(size);Check(InitializeProcThreadAttributeList(list,3,0,ref size),"attribute list");
            Cap c=new Cap();c.sid=sid;int capSize=Marshal.SizeOf(typeof(Cap));cap=Marshal.AllocHGlobal(capSize);Marshal.StructureToPtr(c,cap,false);
            Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20009),cap,new IntPtr(capSize),IntPtr.Zero,IntPtr.Zero),"security capabilities");
            handles=Marshal.AllocHGlobal(IntPtr.Size*3);Marshal.Copy(new[]{start.input,start.output,start.error},0,handles,3);
            Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero),"stdio handles");
            deny=Marshal.AllocHGlobal(4);Marshal.WriteInt32(deny,1);
            Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x2000e),deny,new IntPtr(4),IntPtr.Zero,IntPtr.Zero),"child policy");
            start.attributes=list;
            job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero,"job");
            ExtendedLimits limits=new ExtendedLimits();
            limits.basic.flags=0x2000|0x8|0x200;limits.basic.active=1;
            limits.jobMemory=UIntPtr.Size==8?new UIntPtr(8192UL*1024*1024):new UIntPtr(0xe0000000u);
            Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(ExtendedLimits))),"job limits");
            string exe=Path.GetFullPath(a[2]);
            if(exe.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase))exe=drive+exe.Substring(root.Length);
            string args=File.ReadAllText(a[3]).Replace(root.Replace('\\','/')+"/",drive+"/");
            string argsPath=Path.Combine(a[1],"trial.args");File.WriteAllText(argsPath,args,new UTF8Encoding(false));
            string mappedWork=drive+Path.GetFullPath(a[1]).Substring(root.Length);
            foreach(string key in new[]{"TEMP","TMP","USERPROFILE","LOCALAPPDATA","APPDATA","PROGRAMDATA"}){
                string value=Environment.GetEnvironmentVariable(key);
                if(value!=null && value.StartsWith(root+"\\",StringComparison.OrdinalIgnoreCase))Environment.SetEnvironmentVariable(key,drive+value.Substring(root.Length));
            }
            string line="\""+exe+"\" \"@"+Path.Combine(mappedWork,"trial.args")+"\"";
            Check(CreateProcess(exe,new StringBuilder(line),IntPtr.Zero,IntPtr.Zero,true,0x80000|4,IntPtr.Zero,drive+Path.GetFullPath(a[4]).Substring(root.Length),ref start,out pi),"create isolated JVM");
            launched=true;
            Check(OpenProcessToken(pi.process,8,out token),"child token");int isContainer,returned;
            Check(GetTokenInformation(token,29,out isContainer,4,out returned)&&isContainer==1,"verify AppContainer");
            Check(AssignProcessToJobObject(job,pi.process),"bind job");
            Check(ResumeThread(pi.thread)!=0xffffffff,"resume JVM");ready=true;
            int seconds=Int32.Parse(a[5]); var clock=Stopwatch.StartNew();bool window=false;
            var disk=new DriveInfo(Path.GetPathRoot(root));var accountingBytes=(uint)Marshal.SizeOf(typeof(Accounting));
            while(WaitForSingleObject(pi.process,250)==258) {
                if(File.Exists(Path.Combine(a[6],"cancel")))return 125;
                Accounting io;Check(QueryInformationJobObject(job,8,out io,accountingBytes,IntPtr.Zero),"job IO");
                if(io.writeBytes>2147483648UL||disk.AvailableFreeSpace<384*1024*1024){Console.Error.WriteLine("HXZ_BROKER_STORAGE");return 123;}
                if(!window){
                    EnumWindows(delegate(IntPtr w,IntPtr ignored){
                        int pid; GetWindowThreadProcessId(w,out pid);
                        if(pid!=pi.pid||!IsWindowVisible(w))return true;
                        var cls=new StringBuilder(128);GetClassName(w,cls,cls.Capacity);
                        if(cls.ToString()!="GLFW30")return true;
                        File.WriteAllText(Path.Combine(a[6],"window"),pi.pid.ToString());window=true;return false;
                    },IntPtr.Zero);
                }
                if(clock.Elapsed.TotalSeconds>=seconds){Console.Error.WriteLine("HXZ_BROKER_TIMEOUT");return 124;}
            }
            int result;Check(GetExitCodeProcess(pi.process,out result),"exit status");return result;
        } catch(Exception e){Console.Error.WriteLine("HXZ_BROKER_ERROR: "+e.Message);return 126;}
        finally {
            if(launched&&!ready)TerminateProcess(pi.process,126);
            if(job!=IntPtr.Zero)CloseHandle(job);
            if(launched){WaitForSingleObject(pi.process,5000);CloseHandle(pi.thread);CloseHandle(pi.process);}
            if(token!=IntPtr.Zero)CloseHandle(token);
            if(list!=IntPtr.Zero){DeleteProcThreadAttributeList(list);Marshal.FreeHGlobal(list);}
            if(cap!=IntPtr.Zero)Marshal.FreeHGlobal(cap);if(deny!=IntPtr.Zero)Marshal.FreeHGlobal(deny);if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);
            if(sid!=IntPtr.Zero){FreeSid(sid);DeleteAppContainerProfile(name);}
            if(drive!=null)DefineDosDevice(15,drive,target);
        }
    }
}
