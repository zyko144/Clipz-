// Appels Windows directs (sans PowerShell en tâche de fond) : jeu au premier plan, écrans DXGI,
// priorité des processus, chiffrement du jeton, démarrage avec Windows.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
pub struct Rect { pub x: i32, pub y: i32, pub width: i32, pub height: i32 }

#[derive(Clone, Debug, Default)]
pub struct Fg { pub hwnd: isize, pub pid: u32, pub full: bool, pub desc: String, pub title: String, pub proc_name: String, pub exe: String, pub monitor: Option<Rect> }

#[derive(Clone, Debug)]
pub struct Output { pub adapter: u32, pub output: u32, pub rect: Rect }

#[derive(Clone, Copy)]
pub enum Priority { Below, Normal, Above }

#[cfg(windows)]
mod imp {
    use super::*;
    use std::ffi::c_void;
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree, POINT, RECT};
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY};
    use windows::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
    use windows::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    use windows::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, SetPriorityClass, ABOVE_NORMAL_PRIORITY_CLASS, BELOW_NORMAL_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetForegroundWindow, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId};

    fn wide(s: &str) -> Vec<u16> { s.encode_utf16().chain(Some(0)).collect() }
    fn rect(r: RECT) -> Rect { Rect { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top } }

    fn exe_of(pid: u32) -> String {
        unsafe {
            let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
            let mut buf = [0u16; 1024]; let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
            let _ = CloseHandle(h);
            if ok { String::from_utf16_lossy(&buf[..len as usize]) } else { String::new() }
        }
    }
    /// Description du programme (« Rocket League », « Fortnite »…) lue dans ses informations de version.
    pub fn file_description(exe: &str) -> String {
        unsafe {
            let w = wide(exe);
            let size = GetFileVersionInfoSizeW(PCWSTR(w.as_ptr()), None);
            if size == 0 { return String::new(); }
            let mut data = vec![0u8; size as usize];
            if GetFileVersionInfoW(PCWSTR(w.as_ptr()), 0, size, data.as_mut_ptr() as *mut c_void).is_err() { return String::new(); }
            let mut p: *mut c_void = std::ptr::null_mut(); let mut len = 0u32;
            let tr = wide("\\VarFileInfo\\Translation");
            let lang = if VerQueryValueW(data.as_ptr() as *const c_void, PCWSTR(tr.as_ptr()), &mut p, &mut len).as_bool() && len >= 4 {
                let t = std::slice::from_raw_parts(p as *const u16, 2); format!("{:04x}{:04x}", t[0], t[1])
            } else { "040904b0".into() };
            for l in [lang.as_str(), "040904b0", "040904e4"] {
                let q = wide(&format!("\\StringFileInfo\\{l}\\FileDescription"));
                if VerQueryValueW(data.as_ptr() as *const c_void, PCWSTR(q.as_ptr()), &mut p, &mut len).as_bool() && len > 1 {
                    let s = std::slice::from_raw_parts(p as *const u16, len as usize);
                    return String::from_utf16_lossy(s).trim_end_matches('\0').trim().to_string();
                }
            }
            String::new()
        }
    }
    pub fn foreground() -> Option<Fg> {
        unsafe {
            let h = GetForegroundWindow();
            if h.0.is_null() { return None; }
            let mut pid = 0u32; GetWindowThreadProcessId(h, Some(&mut pid));
            let mut r = RECT::default(); let _ = GetWindowRect(h, &mut r);
            let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            let _ = GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST), &mut mi);
            let m = mi.rcMonitor;
            let full = r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom;
            let mut t = [0u16; 512]; let n = GetWindowTextW(h, &mut t);
            let exe = exe_of(pid);
            let proc_name = std::path::Path::new(&exe).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            Some(Fg { hwnd: h.0 as isize, pid, full, desc: if exe.is_empty() { String::new() } else { file_description(&exe) }, title: String::from_utf16_lossy(&t[..n.max(0) as usize]), proc_name, exe, monitor: Some(rect(m)) })
        }
    }
    pub fn primary_monitor() -> Rect {
        unsafe {
            let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            let _ = GetMonitorInfoW(MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY), &mut mi);
            rect(mi.rcMonitor)
        }
    }
    /// Zone utile (sans la barre des tâches) de l'écran où se trouve la souris.
    pub fn work_area_at_cursor() -> Rect {
        unsafe {
            let mut p = POINT::default(); let _ = GetCursorPos(&mut p);
            let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            let _ = GetMonitorInfoW(MonitorFromPoint(p, MONITOR_DEFAULTTONEAREST), &mut mi);
            rect(mi.rcWork)
        }
    }
    pub fn work_area_of(m: Rect) -> Rect {
        unsafe {
            let mut mi = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            let _ = GetMonitorInfoW(MonitorFromPoint(POINT { x: m.x + m.width / 2, y: m.y + m.height / 2 }, MONITOR_DEFAULTTONEAREST), &mut mi);
            rect(mi.rcWork)
        }
    }
    /// Sorties DXGI (carte graphique + écran) : ddagrab doit filmer le bon écran, même avec plusieurs GPU.
    pub fn dxgi_outputs() -> Vec<Output> {
        let mut out = vec![];
        unsafe {
            let Ok(f) = CreateDXGIFactory1::<IDXGIFactory1>() else { return out };
            for a in 0..32u32 {
                let Ok(ad) = f.EnumAdapters1(a) else { break };
                for o in 0..32u32 {
                    let Ok(op) = ad.EnumOutputs(o) else { break };
                    if let Ok(d) = op.GetDesc() { if d.AttachedToDesktop.as_bool() { let r = rect(d.DesktopCoordinates); if r.width > 0 && r.height > 0 { out.push(Output { adapter: a, output: o, rect: r }); } } }
                }
            }
        }
        out
    }
    pub fn set_priority(handle: isize, p: Priority) {
        let class = match p { Priority::Below => BELOW_NORMAL_PRIORITY_CLASS, Priority::Normal => NORMAL_PRIORITY_CLASS, Priority::Above => ABOVE_NORMAL_PRIORITY_CLASS };
        unsafe { let _ = SetPriorityClass(HANDLE(handle as *mut c_void), class); }
    }
    unsafe fn blob_vec(b: &CRYPT_INTEGER_BLOB) -> Vec<u8> { let v = std::slice::from_raw_parts(b.pbData, b.cbData as usize).to_vec(); let _ = LocalFree(HLOCAL(b.pbData as *mut c_void)); v }
    pub fn protect(data: &[u8]) -> Option<Vec<u8>> {
        unsafe {
            let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
            let mut out = CRYPT_INTEGER_BLOB::default();
            CryptProtectData(&input, PCWSTR::null(), None, None, None, 0, &mut out).ok()?;
            Some(blob_vec(&out))
        }
    }
    pub fn unprotect(data: &[u8]) -> Option<Vec<u8>> {
        unsafe {
            let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
            let mut out = CRYPT_INTEGER_BLOB::default();
            CryptUnprotectData(&input, None, None, None, None, 0, &mut out).ok()?;
            Some(blob_vec(&out))
        }
    }
    pub fn set_autostart(on: bool) {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        if let Ok((k, _)) = RegKey::predef(HKEY_CURRENT_USER).create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") {
            if on { if let Ok(exe) = std::env::current_exe() { let _ = k.set_value("Clipz", &format!("\"{}\" --demarrage", exe.display())); } }
            else { let _ = k.delete_value("Clipz"); }
        }
    }
    pub fn steam_path() -> Option<String> {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam").ok()?.get_value::<String, _>("SteamPath").ok()
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    pub fn foreground() -> Option<Fg> { None }
    pub fn primary_monitor() -> Rect { Rect { x: 0, y: 0, width: 1920, height: 1080 } }
    pub fn work_area_at_cursor() -> Rect { primary_monitor() }
    pub fn work_area_of(m: Rect) -> Rect { m }
    pub fn dxgi_outputs() -> Vec<Output> { vec![] }
    pub fn set_priority(_h: isize, _p: Priority) {}
    pub fn protect(d: &[u8]) -> Option<Vec<u8>> { Some(d.to_vec()) }
    pub fn unprotect(d: &[u8]) -> Option<Vec<u8>> { Some(d.to_vec()) }
    pub fn set_autostart(_on: bool) {}
    pub fn steam_path() -> Option<String> { None }
}
pub use imp::*;

/// Priorité d'un processus enfant (ffmpeg) : la capture juste au-dessus, les travaux de fond en dessous du jeu.
pub fn child_priority(child: &std::process::Child, p: Priority) {
    #[cfg(windows)] { use std::os::windows::io::AsRawHandle; set_priority(child.as_raw_handle() as isize, p); }
    #[cfg(not(windows))] { let _ = (child, p); }
}

/// Commande sans fenêtre de console.
pub fn hidden(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(windows)] { use std::os::windows::process::CommandExt; cmd.creation_flags(0x0800_0000); }
    cmd
}
