// Manette PlayStation : un appui sur le bouton choisi garde un clip (lecture HID, sans pilote ni logiciel en plus).
// Lue seulement quand le replay tourne.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub fn button_bits(button: &str) -> (usize, u8) {
    match button { "l3" => (0, 0x40), "share" => (0, 0x10), "options" => (0, 0x20), "ps" => (1, 0x01), "touchpad" => (1, 0x02), _ => (0, 0x80) }
}
/// Le bouton est-il enfoncé dans ce rapport HID ? (USB et Bluetooth, DualShock 4 et DualSense)
pub fn button_down(ds5: bool, data: &[u8], button: &str) -> Option<bool> {
    let (group, bit) = button_bits(button);
    let id = *data.first()?;
    let at = if ds5 { match id { 0x31 => 10, 0x01 => if data.len() >= 64 { 9 } else { 6 }, _ => return None } } else { match id { 0x11 => 8, 0x01 => 6, _ => return None } };
    data.get(at + group).map(|b| b & bit != 0)
}

pub struct Pads { stop: Arc<AtomicBool> }
impl Drop for Pads { fn drop(&mut self) { self.stop.store(true, Ordering::SeqCst); } }

#[cfg(windows)]
pub fn watch(button: String, on_press: impl Fn() + Send + Sync + 'static) -> Pads {
    use std::collections::HashSet;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    let stop = Arc::new(AtomicBool::new(false));
    let on_press = Arc::new(on_press);
    let open = Arc::new(Mutex::new(HashSet::<String>::new()));
    let s = stop.clone();
    std::thread::spawn(move || {
        let Ok(mut api) = hidapi::HidApi::new() else { return };
        while !s.load(Ordering::SeqCst) {
            let _ = api.refresh_devices();
            for d in api.device_list() {
                let ds5 = match (d.vendor_id(), d.product_id()) { (0x054c, 0x05c4 | 0x09cc | 0x0ba0) => false, (0x054c, 0x0ce6 | 0x0df2) => true, _ => continue };
                let path = d.path().to_string_lossy().to_string();
                if open.lock().unwrap().contains(&path) { continue; }
                let Ok(dev) = d.open_device(&api) else { continue };
                open.lock().unwrap().insert(path.clone());
                let (s, on_press, open, button) = (s.clone(), on_press.clone(), open.clone(), button.clone());
                std::thread::spawn(move || {
                    let mut buf = [0u8; 128]; let (mut down, mut last) = (false, Instant::now() - Duration::from_secs(10));
                    while !s.load(Ordering::SeqCst) {
                        match dev.read_timeout(&mut buf, 500) {
                            Ok(0) => continue,
                            Ok(n) => if let Some(state) = button_down(ds5, &buf[..n], &button) {
                                // Un clip au moment où le bouton s'enfonce, 3 s minimum entre deux.
                                if state != down { down = state; if down && last.elapsed() >= Duration::from_secs(3) { last = Instant::now(); on_press(); } }
                            },
                            Err(_) => break,
                        }
                    }
                    open.lock().unwrap().remove(&path);
                });
            }
            for _ in 0..50 { if s.load(Ordering::SeqCst) { break; } std::thread::sleep(Duration::from_millis(100)); }
        }
    });
    Pads { stop }
}
#[cfg(not(windows))]
pub fn watch(_button: String, _on_press: impl Fn() + Send + Sync + 'static) -> Pads { Pads { stop: Arc::new(AtomicBool::new(false)) } }

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn r3() {
        let mut usb = vec![0u8; 64]; usb[0] = 0x01; usb[6] = 0x80;
        assert_eq!(button_down(false, &usb, "r3"), Some(true));
        assert_eq!(button_down(true, &usb, "r3"), Some(false));
        let mut bt = vec![0u8; 78]; bt[0] = 0x31; bt[11] = 0x02;
        assert_eq!(button_down(true, &bt, "touchpad"), Some(true));
    }
}
