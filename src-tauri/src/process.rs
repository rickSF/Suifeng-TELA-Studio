//! 跨平台子进程辅助工具（统一处理 Windows 无黑窗 `CREATE_NO_WINDOW` 标志）

use std::ffi::OsStr;
use std::process::Stdio;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x08000000;

/// 为 `tokio::process::Command` 附加 Windows 无黑窗标志。
pub fn hide_window_tokio(cmd: &mut tokio::process::Command) -> &mut tokio::process::Command {
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// 为 `std::process::Command` 附加 Windows 无黑窗标志。
pub fn hide_window_std(cmd: &mut std::process::Command) -> &mut std::process::Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// 构造无黑窗且关闭标准输入的异步子进程命令（常用于 FFmpeg / FFprobe / TELA CLI）。
pub fn silent_tokio_cmd(bin: impl AsRef<OsStr>) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(bin);
    hide_window_tokio(&mut cmd);
    cmd.stdin(Stdio::null());
    cmd.kill_on_drop(true);
    cmd
}
