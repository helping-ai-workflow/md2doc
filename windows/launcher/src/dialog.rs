//! Native dialogs. Copy is English, matching md2doc's UI.

/// A modal error box titled "md2doc".
#[cfg(windows)]
pub fn error(text: &str) {
    use crate::registry::apply::wide;
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let (text, title) = (wide(text), wide("md2doc"));
    // SAFETY: both buffers are NUL-terminated and outlive the call.
    unsafe {
        MessageBoxW(std::ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR);
    }
}
