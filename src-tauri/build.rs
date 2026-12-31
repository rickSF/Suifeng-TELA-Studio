fn main() {
    println!("cargo:rerun-if-env-changed=SUIFENG_BUILD_ID");
    println!("cargo:rerun-if-env-changed=SUIFENG_MODEL_SET");
    if let Ok(id) = std::env::var("SUIFENG_BUILD_ID") {
        assert_eq!(id, concat!("v", env!("CARGO_PKG_VERSION")), "Studio build ID mismatch");
    }
    #[cfg(feature = "desktop")]
    {
        // The portable release embeds Vite output, including the MAGI panel.
        println!("cargo:rerun-if-changed=../dist");
        tauri_build::build();
    }
}
