//! テスト専用の共通部品です。

use std::fs;
use std::path::{Path, PathBuf};

/// テスト用の一時ディレクトリです。Dropで中身ごと削除されるため、
/// テスト側で後始末を書く必要がありません。途中でpanicしても
/// 残骸が残りません。
pub struct TestDirectory {
    path: PathBuf,
}

impl TestDirectory {
    /// 同じ名前のテストが並列実行されても衝突しないよう、呼び出しごとに
    /// 連番を付けて一意なディレクトリを作ります。
    pub fn new(name: &str) -> Self {
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let sequence = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "mayo-test-{}-{name}-{sequence}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl std::ops::Deref for TestDirectory {
    type Target = Path;

    fn deref(&self) -> &Path {
        &self.path
    }
}

impl AsRef<Path> for TestDirectory {
    fn as_ref(&self) -> &Path {
        &self.path
    }
}

impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}
