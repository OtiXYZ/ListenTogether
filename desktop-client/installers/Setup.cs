using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

internal static class TongpinSetup
{
    const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Tongpin.Desktop";
    const string Marker = ".tongpin-install";
    const string Identity = "tongpin-desktop:user-local:v1";
    static readonly string Target = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Tongpin", "Desktop");
    static readonly string Player = Path.Combine(Target, Bundle.Entry);
    static readonly string RemoveExe = Path.Combine(Target, "Uninstall.exe");
    static readonly string Start = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "同频.lnk");
    static readonly string Desktop = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "同频.lnk");

    static Stream Resource(string name) {
        Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if (s == null) throw new InvalidDataException("安装资源不完整，请重新获取安装包。");
        return s;
    }

    static BitmapImage Picture(string name) {
        using (var stream = Resource(name)) {
            var bitmap = new BitmapImage();
            bitmap.BeginInit();
            bitmap.CacheOption = BitmapCacheOption.OnLoad;
            bitmap.StreamSource = stream;
            bitmap.EndInit();
            return bitmap;
        }
    }

    static void Shortcut(string file, bool create) {
        if (!create && !File.Exists(file)) return;
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(file);
        if (File.Exists(file) && !String.Equals((string)link.TargetPath,Player,StringComparison.OrdinalIgnoreCase)) return;
        if (!create) {
            File.Delete(file);
            return;
        }
        link.TargetPath = Player;
        link.WorkingDirectory = Target;
        link.IconLocation = Player + ",0";
        link.Description = "同频";
        link.Save();
    }

    static void Register(bool desktop) {
        using (var key = Registry.CurrentUser.CreateSubKey(Key)) {
            key.SetValue("DisplayName", "同频");
            key.SetValue("DisplayVersion", Bundle.Version);
            key.SetValue("DisplayIcon", Player);
            key.SetValue("InstallLocation", Target);
            key.SetValue("UninstallString", "\"" + RemoveExe + "\"");
            key.SetValue("Publisher", "同频");
            key.SetValue("NoModify", 1);
            key.SetValue("NoRepair", 1);
            key.SetValue("EstimatedSize", Bundle.Size*1024);
        }
        Shortcut(Start,true);
        Shortcut(Desktop,desktop);
    }

    static string SafePath(string dir, string relative) {
        string file = Path.GetFullPath(Path.Combine(dir,relative));
        if (Path.IsPathRooted(relative) || relative.Contains(":") ||
            !file.StartsWith(dir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("安装文件路径无效。");
        return file;
    }

    static void CheckTarget() {
        if (!Directory.Exists(Target)) return;
        if (File.GetAttributes(Target).HasFlag(FileAttributes.ReparsePoint)
            || !File.Exists(Path.Combine(Target, Marker))
            || File.ReadLines(Path.Combine(Target,Marker)).FirstOrDefault() != Identity)
            throw new IOException("安装目录中已有其他文件，请先检查安装位置。");
        foreach (var p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(Player))) {
            try {
                if (String.Equals(p.MainModule.FileName,Player,StringComparison.OrdinalIgnoreCase))
                    throw new IOException("请先退出正在运行的同频，再重试。");
            } catch (Win32Exception) { }
            finally { p.Dispose(); }
        }
    }

    // Remove only files installed by this package, never the listener's profile.
    static void RemoveFiles(string dir) {
        var record = Path.Combine(dir, Marker);
        string[] files = File.ReadAllLines(record);
        if (files.FirstOrDefault() != Identity) throw new InvalidDataException("未找到安装记录。");
        var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string entry in files.Skip(1)) {
            var path = SafePath(dir,entry);
            for (string folder=Path.GetDirectoryName(path);folder!=dir;folder=Path.GetDirectoryName(folder)) {
                if (Directory.Exists(folder) && File.GetAttributes(folder).HasFlag(FileAttributes.ReparsePoint))
                    throw new IOException("安装目录中存在链接，请检查目录。");
                dirs.Add(folder);
            }
            File.Delete(path);
        }
        foreach (string folder in dirs.OrderByDescending(d=>d.Length))
            if (Directory.Exists(folder) && !Directory.EnumerateFileSystemEntries(folder).Any()) Directory.Delete(folder);
        File.Delete(record);
        if (!Directory.EnumerateFileSystemEntries(dir).Any()) Directory.Delete(dir);
    }

    static void Install(bool desktop, Action<int> report) {
        CheckTarget();
        string parent = Path.GetDirectoryName(Target);
        Directory.CreateDirectory(parent);
        string stage = Path.Combine(parent, "stage-" + Guid.NewGuid().ToString("N"));
        string prior = stage + "-previous";
        bool replaced = false, promoted = false;
        Directory.CreateDirectory(stage);
        try {
            var list = new List<string> { Identity };
            using (var input = Resource("player"))
            using (var zip = new ZipArchive(input,ZipArchiveMode.Read,false,Encoding.UTF8)) {
                long total = zip.Entries.Sum(entry=>entry.Length), done=0;
                if (total == 0) throw new InvalidDataException("找不到应用文件。");
                if (new DriveInfo(Path.GetPathRoot(stage)).AvailableFreeSpace < total + 16777216)
                    throw new IOException("可用空间不足，请清理磁盘后重试。");
                var buffer = new byte[512*1024];
                foreach (var entry in zip.Entries) {
                    if (entry.Name == "") continue;
                    string path = SafePath(stage,entry.FullName);
                    list.Add(entry.FullName);
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    using (var source=entry.Open())
                    using (var file=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                        int n;
                        while ((n=source.Read(buffer,0,buffer.Length))>0) {
                            file.Write(buffer,0,n);
                            done += n;
                            report((int)(done*95/total));
                        }
                        if (file.Length!=entry.Length) throw new InvalidDataException("安装文件不完整。");
                    }
                }
            }
            using (Stream source = Resource("uninstall"))
            using (var output = File.Create(Path.Combine(stage,"Uninstall.exe"))) source.CopyTo(output);
            list.Add("Uninstall.exe");
            if (!File.Exists(Path.Combine(stage,Bundle.Entry))) throw new InvalidDataException("应用主程序缺失。");
            File.WriteAllLines(Path.Combine(stage,Marker),list);
            CheckTarget();
            if (Directory.Exists(Target)) { Directory.Move(Target,prior); replaced=true; }
            Directory.Move(stage,Target);
            promoted=true;
            Register(desktop);
        } catch {
            if (promoted) Directory.Move(Target,stage);
            if (replaced) Directory.Move(prior,Target);
            else if (promoted) {
                Shortcut(Start,false);
                Shortcut(Desktop,false);
                Registry.CurrentUser.DeleteSubKeyTree(Key,false);
            }
            throw;
        } finally {
            if (Directory.Exists(stage)) Directory.Delete(stage,true);
        }
        if (replaced) {
            try { RemoveFiles(prior); }
            catch (IOException) { /* Locked files can be released after the app exits. */ }
        }
        report(100);
    }

    static void Remove() {
        CheckTarget();
        if (!File.Exists(RemoveExe)) throw new IOException("应用已经卸载。");
        RemoveFiles(Target);
        Shortcut(Start,false);
        Shortcut(Desktop,false);
        Registry.CurrentUser.DeleteSubKeyTree(Key,false);
    }

    [STAThread]
    public static int Main(string[] args) {
        try {
#if UNINSTALL
            if (String.Equals(Assembly.GetExecutingAssembly().Location,RemoveExe,StringComparison.OrdinalIgnoreCase)) {
                // Run outside the application folder so Windows can release every installed file.
                string copy=Path.Combine(Path.GetTempPath(),"Tongpin-Remove-"+Guid.NewGuid().ToString("N")+".exe");
                File.Copy(RemoveExe,copy,false);
                Process.Start(copy);
                return 0;
            }
            bool removing=true;
#else
            bool removing=false;
#endif
            bool first;
            using (var guard = new System.Threading.Mutex(true, @"Local\Tongpin.Desktop.Setup", out first)) {
                if (!first) return 1;
                return ShowWizard(removing);
            }
        } catch (Exception e) {
            MessageBox.Show(e.Message, "同频", MessageBoxButton.OK,MessageBoxImage.Error);
            return 1;
        }
    }

    static int ShowWizard(bool removing) {
        Window ui;
        using (var xaml = Resource("window")) ui = (Window)XamlReader.Load(xaml);
        ((Image)ui.FindName("Wave")).Source = Picture("hero");
        ((Image)ui.FindName("Logo")).Source = Picture("logo");
        var header=(Grid)ui.FindName("Header");
        var title=(TextBlock)ui.FindName("Heading");
        var caption=(TextBlock)ui.FindName("Caption");
        var place=(TextBlock)ui.FindName("Location");
        var label=(TextBlock)ui.FindName("DirectoryLabel");
        var result=(TextBlock)ui.FindName("Result");
        var shortcut=(CheckBox)ui.FindName("Shortcut");
        var action=(Button)ui.FindName("Action");
        var cancel=(Button)ui.FindName("Cancel");
        var close=(Button)ui.FindName("Dismiss");
        var progress=(ProgressBar)ui.FindName("Progress");
        bool busy=false, finished=false;
        int code=1;
        place.Text=Target;
        place.ToolTip=Target;
        ((TextBlock)ui.FindName("Version")).Text="Windows  x64     /     "+Bundle.Version;
        if (removing) {
            ui.Title="卸载同频";
            title.Text="卸载同频桌面版？";
            caption.Text="将移除程序和快捷方式，保留本机账号与播放设置。";
            label.Text="应用位置";
            action.Content="确认卸载";
            shortcut.Visibility=Visibility.Collapsed;
        } else if (File.Exists(Player)) {
            title.Text="更新同频桌面版";
            caption.Text="保留本机账号和播放设置，替换应用文件。";
            action.Content="更新同频";
            shortcut.IsChecked=File.Exists(Desktop);
        }
        header.MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e) {
            if (!close.IsMouseOver && e.LeftButton==MouseButtonState.Pressed) ui.DragMove();
        };
        ui.Closing += delegate(object sender, CancelEventArgs e) { e.Cancel=busy; };
        ui.PreviewKeyDown += delegate(object sender, KeyEventArgs e) { if(e.Key==System.Windows.Input.Key.Escape && !busy) ui.Close(); };
        close.Click += delegate {ui.Close();};
        cancel.Click += delegate {ui.Close();};
        action.Click += delegate {
            if (finished) {
                if (!removing) {
                    try { Process.Start(new ProcessStartInfo(Player) {WorkingDirectory=Target}); }
                    catch (Exception e) { MessageBox.Show(ui,e.Message,"同频"); return; }
                }
                ui.Close();
                return;
            }
            bool desktop=shortcut.IsChecked==true;
            busy=true;
            action.IsEnabled=cancel.IsEnabled=close.IsEnabled=false;
            shortcut.Visibility=result.Visibility=Visibility.Collapsed;
            title.Text=removing?"正在卸载同频":"正在安装同频";
            caption.Text=removing?"正在移除应用文件。":"正在准备播放器和桌面组件。";
            progress.Value=0;
            progress.Visibility=Visibility.Visible;
            action.Content=removing?"正在卸载":"正在安装";
            var worker=new BackgroundWorker { WorkerReportsProgress=true };
            worker.ProgressChanged += delegate(object o, ProgressChangedEventArgs e) {progress.Value=e.ProgressPercentage;};
            worker.DoWork += delegate {
                int old=-1;
                if(removing) Remove();
                else Install(desktop,delegate(int value) {
                    if(value!=old) {old=value;worker.ReportProgress(value);}
                });
            };
            worker.RunWorkerCompleted += delegate(object o,RunWorkerCompletedEventArgs e) {
                busy=false;
                action.IsEnabled=cancel.IsEnabled=close.IsEnabled=true;
                progress.Visibility=Visibility.Collapsed;
                result.Visibility=Visibility.Visible;
                if(e.Error!=null) {
                    title.Text=removing?"卸载未完成":"安装未完成";
                    caption.Text="请关闭其他同频窗口后重试。";
                    result.Text=e.Error.GetBaseException().Message;
                    result.ToolTip=result.Text;
                    result.Foreground=System.Windows.Media.Brushes.Firebrick;
                    action.Content="重试";
                    return;
                }
                code=0;
                finished=true;
                title.Text=removing?"已卸载同频":"安装完成";
                caption.Text=removing?"本机账号和播放设置已保留。":"现在可以从开始菜单打开同频。";
                result.Foreground=new System.Windows.Media.SolidColorBrush(System.Windows.Media.Color.FromRgb(4,119,112));
                result.Text=removing?"已移除应用和快捷方式。":desktop?"已添加到开始菜单和桌面。":"已添加到开始菜单。";
                action.Content=removing?"完成":"打开同频";
                cancel.Content="稍后打开";
                if (removing) cancel.Visibility=Visibility.Collapsed;
            };
            worker.RunWorkerAsync();
        };
        ui.ShowDialog();
        return code;
    }
}
