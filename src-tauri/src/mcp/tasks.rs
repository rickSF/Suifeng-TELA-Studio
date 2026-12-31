//! MCP 异步后台长任务注册表（防云端 HTTPS 反向代理 504 网关超时）

use serde::Serialize;
use serde_json::Value;
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::project::store::now_ms;

const MAX_RETAINED_TASKS: usize = 100;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTaskRecord {
    pub task_id: String,
    pub tool: String,
    /// "running" | "succeeded" | "failed"
    pub status: String,
    pub created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Default)]
pub struct McpTaskRegistry {
    tasks: RwLock<Vec<McpTaskRecord>>,
}

impl McpTaskRegistry {
    pub fn new() -> Self {
        Self {
            tasks: RwLock::new(Vec::new()),
        }
    }

    pub async fn create(&self, tool: &str) -> String {
        let task_id = format!("mcptask_{}", &Uuid::new_v4().simple().to_string()[..12]);
        let rec = McpTaskRecord {
            task_id: task_id.clone(),
            tool: tool.to_string(),
            status: "running".to_string(),
            created_at: now_ms(),
            finished_at: None,
            duration_ms: None,
            progress: None,
            result: None,
            error: None,
        };
        let mut guard = self.tasks.write().await;
        guard.insert(0, rec);
        // 仅淘汰最旧的非运行中任务，永不驱逐仍在执行的长任务
        while guard.len() > MAX_RETAINED_TASKS {
            if let Some(pos) = guard.iter().rposition(|t| t.status != "running") {
                guard.remove(pos);
            } else {
                break;
            }
        }
        task_id
    }

    pub async fn update_progress(&self, task_id: &str, progress: Value) {
        let mut guard = self.tasks.write().await;
        if let Some(rec) = guard.iter_mut().find(|t| t.task_id == task_id) {
            if rec.status == "running" {
                rec.progress = Some(progress);
            }
        }
    }

    pub async fn finish_ok(&self, task_id: &str, result: Value) {
        let mut guard = self.tasks.write().await;
        if let Some(rec) = guard.iter_mut().find(|t| t.task_id == task_id) {
            let now = now_ms();
            rec.status = "succeeded".to_string();
            rec.finished_at = Some(now);
            rec.duration_ms = Some((now - rec.created_at).max(0));
            rec.result = Some(result);
            rec.error = None;
        }
    }

    pub async fn finish_err(&self, task_id: &str, error: String) {
        let mut guard = self.tasks.write().await;
        if let Some(rec) = guard.iter_mut().find(|t| t.task_id == task_id) {
            let now = now_ms();
            rec.status = "failed".to_string();
            rec.finished_at = Some(now);
            rec.duration_ms = Some((now - rec.created_at).max(0));
            rec.result = None;
            rec.error = Some(error);
        }
    }

    pub async fn get(&self, task_id: &str) -> Option<McpTaskRecord> {
        self.tasks
            .read()
            .await
            .iter()
            .find(|t| t.task_id == task_id)
            .cloned()
    }

    pub async fn list(&self, limit: usize) -> Vec<McpTaskRecord> {
        let cap = limit.clamp(1, MAX_RETAINED_TASKS);
        self.tasks.read().await.iter().take(cap).cloned().collect()
    }

    pub async fn running_count(&self) -> usize {
        self.tasks
            .read()
            .await
            .iter()
            .filter(|t| t.status == "running")
            .count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn test_mcp_task_registry_lifecycle() {
        let reg = McpTaskRegistry::new();
        let t1 = reg.create("tela_quick_run_video").await;
        let t2 = reg.create("tela_quick_run_image").await;
        assert_eq!(reg.running_count().await, 2);

        reg.update_progress(&t1, json!({ "completedShots": 1, "totalShots": 3, "percent": 33 }))
            .await;
        let mid = reg.get(&t1).await.unwrap();
        assert_eq!(mid.progress.unwrap()["completedShots"], 1);

        reg.finish_ok(&t1, json!({ "id": "qk_1" })).await;
        reg.finish_err(&t2, "simulated error".into()).await;
        assert_eq!(reg.running_count().await, 0);

        let r1 = reg.get(&t1).await.unwrap();
        assert_eq!(r1.status, "succeeded");
        assert_eq!(r1.result.unwrap()["id"], "qk_1");

        let r2 = reg.get(&t2).await.unwrap();
        assert_eq!(r2.status, "failed");
        assert_eq!(r2.error.as_deref(), Some("simulated error"));

        let listed = reg.list(10).await;
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].task_id, t2);
    }

    #[tokio::test]
    async fn test_running_task_never_evicted_by_finished_tasks() {
        let reg = McpTaskRegistry::new();
        let long_task = reg.create("tela_director_render_shot").await;
        for _ in 0..120 {
            let short = reg.create("tela_quick_run_image").await;
            reg.finish_ok(&short, json!({"ok": true})).await;
        }
        assert!(
            reg.get(&long_task).await.is_some(),
            "running task must not be evicted when finished tasks exceed cap"
        );
        reg.finish_ok(&long_task, json!({"done": 1})).await;
        assert_eq!(
            reg.get(&long_task).await.unwrap().status,
            "succeeded"
        );
    }
}
