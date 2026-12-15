namespace Lila.OniMcp
{
    /// <summary>串行化 HTTP 请求，并由所属场景的主线程消费。</summary>
    internal sealed class McpLoad
    {
        /// <summary>仅显式等待选人的新游戏使用。</summary>
        internal readonly McpDraft draft = new McpDraft();
        /// <summary>每次 MOD 进程初始化生成，供宿主拒绝错连上轮进程。</summary>
        internal readonly string BootId = System.Guid.NewGuid().ToString("N");
        /// <summary>主线程最近报告的场景。</summary>
        private string phase = "starting";
        /// <summary>待执行的操作，切场景时丢弃。</summary>
        private string pending;
        /// <summary>提交时的场景，避免菜单退出误用于已加载的存档。</summary>
        private bool fromGame;
        /// <summary>Unity 最近一次采样的焦点状态。</summary>
        public volatile bool focused;
        /// <summary>向客户端报告当前阶段。</summary>
        public string Phase { get { lock (this) return phase; } }

        /// <summary>菜单操作在主线程按同一规则重新检查。</summary>
        private static bool IsMenuLoad(string command) => command == McpProtocol.LOAD ||
            command.StartsWith(McpProtocol.NEW + ":", System.StringComparison.Ordinal) ||
            command.StartsWith(McpProtocol.NAMED + ":", System.StringComparison.Ordinal);

        /// <summary>一次只允许提交一项操作。</summary>
        public bool Request(string command)
        {
            lock (this)
            {
                if (pending != null) return false;
                fromGame = phase == "playing";
                if (IsMenuLoad(command) && phase != "menu" && !(phase == "blocked" && command != McpProtocol.LOAD)) return false;
                if (command == McpProtocol.PAUSE && !fromGame) return false;
                if (command == McpProtocol.QUIT && !fromGame && phase != "menu" && phase != "blocked") return false;
                pending = command;
                return true;
            }
        }

        /// <summary>卸载场景或执行出错时取消请求。</summary>
        public void Reset(string value)
        {
            lock (this)
            {
                pending = null;
                phase = value;
            }
        }

        /// <summary>主线程界面采样可发布不带待执行命令的阶段。</summary>
        internal void SetPhase(string value)
        {
            lock (this) if (pending == null && phase != "quitting") phase = value;
        }

        /// <summary>执行前再次核对所处界面，拒绝跨场景操作。</summary>
        public string Tick(string current)
        {
            lock (this)
            {
                if (phase == "quitting" || phase == "failed") return null;
                if (phase == "loading" && current != "playing") return null;
                phase = current;
                string command = pending;
                pending = null;
                if (command == null || fromGame != (current == "playing")) return null;
                if (IsMenuLoad(command))
                {
                    if (current != "menu" && !(current == "blocked" && command != McpProtocol.LOAD)) return null;
                    phase = "loading";
                }
                if (command == McpProtocol.QUIT) phase = "quitting";
                return command;
            }
        }
    }
}
