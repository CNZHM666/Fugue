using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Threading;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

class FugueUpdate {
    static readonly string txn = Path.GetDirectoryName(typeof(FugueUpdate).Assembly.Location);
    static string FileAt(string name) { return Path.Combine(txn,name); }
    static void Check(bool ok) { if(!ok) throw new InvalidDataException("Invalid update state"); }
    static void Log(string line) { File.AppendAllText(FileAt("update.log"),line+Environment.NewLine); }
    static void Prepare(string digest) {
        string stage=FileAt("next");
        Check(!Directory.Exists(stage));
        using(var input=File.OpenRead(FileAt("package.nupkg")))
        using(var sha=SHA256.Create()) {
            Check(BitConverter.ToString(sha.ComputeHash(input)).Replace("-","").ToLowerInvariant()==digest);
            input.Position=0;
            using(var archive=new ZipArchive(input,ZipArchiveMode.Read)){
                long size=0;
                const string prefix="lib/net45/";
                foreach(var entry in archive.Entries){
                    string name=entry.FullName.Replace('\\','/');
                    if(!name.StartsWith(prefix,StringComparison.Ordinal)||name.EndsWith("/"))continue;
                    string part=name.Substring(prefix.Length);
                    Check(!part.Contains(":")&&!part.Contains("../")&&!Path.IsPathRooted(part));
                    string file=Path.GetFullPath(Path.Combine(stage,part));
                    Check(file.StartsWith(stage+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase));
                    size+=entry.Length;
                    Check(size<3000000000L);
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    entry.ExtractToFile(file,false);
                }
            }
        }
        foreach(string file in new[]{"Fugue.exe","resources/app/desktop/main.cjs","resources/app/server.mjs","resources/app/web/index.html"})
            Check(File.Exists(Path.Combine(stage,file)));
    }
    static void Move(string src,string dest) {
        for(int i=0;;i++){
            try { Directory.Move(src,dest); return; }
            catch(IOException){ if(i>=40)throw; }
            catch(UnauthorizedAccessException){ if(i>=40)throw; }
            Thread.Sleep(250);
        }
    }
    static Process Start(string dir,string version) {
        var start=new ProcessStartInfo(Path.Combine(dir,"Fugue.exe"));
        start.WorkingDirectory=dir;
        start.UseShellExecute=false;
        if(version!=null){
            start.EnvironmentVariables["FUGUE_HEALTH_DIR"]=txn;
            start.EnvironmentVariables["FUGUE_HEALTH_VERSION"]=version;
        }else start.EnvironmentVariables["FUGUE_ROLLED_BACK"]="1";
        return Process.Start(start);
    }
    static void Apply(int parent,string dir,string version,string backup) {
        Check(Path.GetDirectoryName(dir)==Path.GetDirectoryName(txn));
        Check(Regex.IsMatch(Path.GetFileName(dir),@"^app-\d+\.\d+\.\d+$"));
        Check(File.Exists(Path.Combine(dir,"Fugue.exe"))&&File.Exists(FileAt("next/Fugue.exe")));
        Check(File.Exists(Path.Combine(backup,"projects-index.txt")));
        Check(!Directory.Exists(FileAt("previous")));
        try { using(var p=Process.GetProcessById(parent)) Check(p.WaitForExit(60000)); }
        catch(ArgumentException) {}
        Process child=null;
        bool moved=false, installed=false;
        try {
            Move(dir,FileAt("previous"));
            moved=true;
            Move(FileAt("next"),dir);
            installed=true;
            child=Start(dir,version);
            for(int i=0;i<450;i++){
                if(child.WaitForExit(200))break;
                if(File.Exists(FileAt("healthy")) && File.ReadAllText(FileAt("healthy"))==version) {
                    Log("ready "+version);
                    return;
                }
            }
            throw new Exception("Startup health check failed");
        } catch(Exception err) {
            Log(err.ToString());
            if(child!=null && !child.HasExited){
                child.Kill();
                Check(child.WaitForExit(15000));
            }
            if(installed)Move(dir,FileAt("failed"));
            if(moved)Move(FileAt("previous"),dir);
            Start(dir,null);
            Log("rolled back");
        }
    }
    static int Main(string[] args){
        try {
            Check(Path.GetFileName(txn).StartsWith(".fugue-update-"));
            if(args[0]=="prepare")Prepare(args[1]);
            else if(args[0]=="apply")Apply(int.Parse(args[1]),Path.GetFullPath(args[2]),args[3],args[4]);
            else return 2;
            return 0;
        }catch(Exception e){Log(e.ToString());return 1;}
    }
}
