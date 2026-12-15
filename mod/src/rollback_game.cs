using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>跨越原生场景切换的一次性凭据。切换时只保留目标和收据，不继承旧控制权限。</summary>
    internal static class RollbackGame
    {
        private static McpRollback ticket;
        private static IReadOnlyList<RollbackSaves.Checkpoint> points;
        private static ConfirmDialogScreen dialog;
        private static readonly System.Diagnostics.Stopwatch Clock = System.Diagnostics.Stopwatch.StartNew();
        private static double Now => Clock.Elapsed.TotalSeconds;
        private static string destination;
        private static double started;
        private const int LOAD_TIMEOUT = 100;
        private const int MAX_ANALYSIS = 120;
        private static double GameTime => GameClock.Instance.GetTimeAsDouble();
        internal static bool Pending => ticket != null && ticket.Pending;

        private static void Validate()
        {
            if (ticket == null || !ticket.Pending) return;
            var bridge = Mod.Bridge;
            ticket.Validate(Now, bridge.identity.Session, bridge.identity.SaveId, bridge.attention.PlayerEpoch, GameTime, SpeedControlScreen.Instance.IsPaused);
            if (!ticket.Pending) Hide();
        }

        /// <summary>列举和准备只用于向玩家展示，任何 MCP 调用都不能同意。</summary>
        internal static JObject Command(JObject args)
        {
            var op = Text(args, "op");
            var bridge = Mod.Bridge;
            Validate();
            if (op == "list")
            {
                Only(args, "op", "guard", "request");
                if (ticket != null && (ticket.Pending || ticket.State == "loading" || ticket.State == "committed"))
                    throw new InvalidOperationException("Rollback already pending");
                var guard = args["guard"] as JObject ?? throw new ArgumentException("Guard required");
                Only(guard, "session", "saveId", "playerEpoch", "world");
                bridge.attention.Guard(guard);
                if (guard["world"] == null || (int)guard["world"] != ClusterManager.Instance.activeWorldId || !McpRollback.Requested(Text(args, "request")) || string.IsNullOrEmpty(bridge.identity.SaveId) || !SpeedControlScreen.Instance.IsPaused)
                    throw new InvalidOperationException("Paused game and direct player request required");
                points = RollbackSaves.List();
                destination = null;
                ticket = new McpRollback(bridge.identity.Session, bridge.identity.SaveId, bridge.attention.PlayerEpoch, GameTime, Now);
                if (points.Count == 0) ticket.Cancel();
                return JObject.FromObject(new
                {
                    id = ticket.Id,
                    session = ticket.Session,
                    saveId = ticket.SaveId,
                    seconds = ticket.Seconds,
                    targets = points.Select(p => new { token = p.Token, cycle = p.Cycle, seconds = p.Seconds, auto = p.AutoSave, savedAt = p.SavedAtUtc })
                });
            }
            if (ticket == null || Text(args, "id") != ticket.Id) throw new InvalidOperationException("Proposal not found");
            if (op == "prepare")
            {
                Only(args, "op", "id", "target", "analysis");
                var key = Text(args, "target");
                var point = points?.FirstOrDefault(p => p.Token == key);
                var analysis = Text(args, "analysis");
                if (ticket.State != "listed" || point == null || analysis.Length > MAX_ANALYSIS || string.IsNullOrWhiteSpace(analysis)
                    || analysis.Any(c => c == '<' || c == '>' || char.IsControl(c)) || NativeAlert.Visible || !RollbackSaves.Bind(key))
                    throw new InvalidOperationException("Invalid checkpoint or evidence");
                ticket.Show(key, Now);
                try { Show(point, analysis); }
                catch { ticket.Cancel(); Hide(); throw; }
            }
            else
            {
                Only(args, "op", "id");
                if (op == "cancel") { ticket.Cancel(); Hide(); }
                else if (op == "commit")
                {
                    if (!ticket.Commit(Text(args, "id"), Now)) throw new InvalidOperationException("No current player approval");
                }
                else if (op == "status") ticket.Pulse(Now);
                else throw new ArgumentException("Unknown operation");
            }
            return JObject.FromObject(new
            {
                id = ticket.Id,
                state = ticket.State,
                source = ticket.Session,
                saveId = ticket.SaveId,
                target = ticket.Target,
                session = destination
            });
        }

        /// <summary>与可自动确认的普通提醒使用不同的窗口实例和回调。关闭或 ESC 一律拒绝。</summary>
        private static void Show(RollbackSaves.Checkpoint point, string analysis)
        {
            var proposal = ticket;
            dialog = KScreenManager.AddChild(Global.Instance.globalCanvas, ScreenPrefabs.Instance.ConfirmDialogScreen.gameObject).GetComponent<ConfirmDialogScreen>();
            dialog.Activate();
            var text = "本次复盘（仅供参考）\n" + analysis + "\n\n目标为第 " + point.Cycle + " 周期" + (point.Seconds.HasValue ? "，模拟秒 " + point.Seconds.Value.ToString("F1") : "") +
                "，" + point.SavedAtUtc.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss") + (point.AutoSave ? " 自动存档" : " 手动存档") +
                "。\n将另存当前进度并载入旧档，之后的进度不会带入。仅本次有效，60 秒未同意则取消。";
            dialog.PopupConfirmDialog(text, () =>
            {
                Validate();
                if (ticket == proposal) proposal.PlayerClick(Now);
            }, () => proposal.Cancel(), title_text: "是否同意读档回退？", confirm_text: "同意并回退", cancel_text: "保留当前进度");
            Record("等待玩家确认回退");
        }

        private static void Hide()
        {
            var old = dialog;
            dialog = null;
            if (old != null && old.gameObject.activeInHierarchy) old.Deactivate();
        }

        internal static void Failed() { ticket?.Fail(); }
        internal static void LoadingFile(string path, bool ok)
        {
            if (ticket?.State == "loading") RollbackSaves.LoadingFile(path, ok);
        }
        private static void Record(string text) => Mod.Bridge.activity.Record(text);

        /// <summary>收到原生加载回调后在可用的第一帧暂停并核验。保持暂停，禁止旧订单重放。</summary>
        internal static bool Tick()
        {
            if (ticket == null) return false;
            Validate();
            if (ticket.State == "waiting" && (dialog == null || !dialog.gameObject.activeInHierarchy)) ticket.Cancel();
            if (ticket.State == "committed")
            {
                var pending = ticket;
                if (!SpeedControlScreen.Instance.IsPaused || pending.Session != Mod.Bridge.identity.Session ||
                    pending.PlayerEpoch != Mod.Bridge.attention.PlayerEpoch || Math.Abs(pending.Seconds - GameTime) > 0.1) { Failed(); return false; }
                started = Now;
                ticket.Loading();
                try { if (!RollbackSaves.Load(ticket.Target)) Failed(); }
                catch { Failed(); }
                return ticket.State == "loading";
            }
            if (ticket.State == "loading")
            {
                if (Now - started > LOAD_TIMEOUT) { Failed(); return false; }
                if (Mod.Bridge.identity.Session == ticket.Session) return true;
                if (!SpeedControlScreen.Instance.IsPaused) SpeedControlScreen.Instance.Pause(false);
                if (!RollbackSaves.LoadedTarget() || GameTime >= ticket.Seconds) Failed();
                else
                {
                    destination = Mod.Bridge.identity.Session;
                    ticket.Loaded();
                    Record("玩家已同意读档回退，已暂停");
                }
            }
            return false;
        }

        /// <summary>常规退出、手动换档会撤销提案。只允许已消费的加载收据跨场景。</summary>
        internal static void Clear()
        {
            if (ticket?.State != "loading") ticket = null;
            points = null;
            Hide();
        }
    }
}
