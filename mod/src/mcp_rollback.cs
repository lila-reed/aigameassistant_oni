using System;
using System.Text.RegularExpressions;

namespace Lila.OniMcp
{
    /// <summary>仅本机玩家的专用对话框能授权。控制令牌、值守授权和文字消息均不能充当同意。</summary>
    internal sealed class McpRollback
    {
        /// <summary>发现候选后留给复盘的时间。</summary>
        internal const int ANALYSIS_SECONDS = 60;
        /// <summary>玩家确认期限，按真实时间计。</summary>
        internal const int CONFIRM_SECONDS = 60;
        private const double CYCLE_SECONDS = 600;
        private const double HEARTBEAT_SECONDS = 8;
        private const double CLICK_SECONDS = 5;
        private double until;
        private double contact;
        internal readonly string Id = Guid.NewGuid().ToString("N");
        internal string State { get; private set; } = "listed";
        internal string Target { get; private set; }
        internal readonly string Session;
        internal readonly string SaveId;
        internal readonly double Seconds;
        internal readonly int PlayerEpoch;
        internal bool Pending => State == "listed" || State == "waiting" || State == "approved";

        /// <summary>只接受独立、肯定的玩家祈使句。严重事故由值守提出备选，仍要求玩家发起。</summary>
        internal static bool Requested(string request) => request != null && request.Length <= 60 &&
            Regex.IsMatch(request.Trim(), @"^(?:请|麻烦)?(?:帮我|为我)?(?:申请|请求|准备|执行|我要|我想)?(?:读档回退|回退存档|回档|回滚存档|回退到旧存档)(?:到(?:上一个存档|最近的存档|最近存档|第?[1-9]\d{0,5}周期))?[。！!]?$");

        /// <summary>秒数必须落在头部标记的周期内且确实早于当前现场。</summary>
        internal static bool Earlier(double seconds, int cycle, double now) =>
            seconds >= 0 && Math.Floor(seconds / CYCLE_SECONDS) == cycle && seconds < now - 1;

        internal McpRollback(string session, string saveId, int epoch, double seconds, double now)
        {
            Session = session; SaveId = saveId; PlayerEpoch = epoch; Seconds = seconds; until = now + ANALYSIS_SECONDS;
        }

        /// <summary>主线程在绘制、点击和提交前均核对初始现场。</summary>
        internal void Validate(double now, string session, string saveId, int epoch, double seconds, bool paused)
        {
            if (!Pending) return;
            if (now >= until || ((State == "waiting" || State == "approved") && now - contact > HEARTBEAT_SECONDS)) State = "expired";
            else if (!paused || session != Session || saveId != SaveId || epoch != PlayerEpoch || Math.Abs(seconds - Seconds) > 0.1) State = "cancelled";
        }
        internal void Pulse(double now) { contact = now; }

        internal void Show(string target, double now)
        {
            if (State != "listed" || string.IsNullOrEmpty(target) || now >= until) throw new InvalidOperationException("Invalid proposal");
            Target = target; State = "waiting"; contact = now; until = now + CONFIRM_SECONDS;
        }

        /// <summary>唯一的同意入口。不提供给 MCP 分派器、通用提示窗或调试接口。</summary>
        internal void PlayerClick(double now)
        {
            if (State == "waiting" && now < until && now - contact <= HEARTBEAT_SECONDS)
            { State = "approved"; until = now + CLICK_SECONDS; }
        }
        internal void Cancel() { if (Pending) State = "cancelled"; }
        internal void Fail() { State = "failed"; }

        /// <summary>提交只消费一次，并在进入原生加载前撤销全部旧授权。</summary>
        internal bool Commit(string id, double now)
        {
            if (id != Id || State != "approved" || now >= until) return false;
            State = "committed"; return true;
        }
        internal void Loading() { if (State == "committed") State = "loading"; }
        internal void Loaded() { if (State == "loading") State = "loaded"; }
    }
}
