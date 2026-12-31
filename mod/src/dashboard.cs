using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>看板由网页按需读取，不注册游戏定时器或逐帧回调。</summary>
    internal static class Dashboard
    {
        private static float? Impact()
        {
            var impactor = Db.Get().GameplayEvents?.LargeImpactor;
            if (impactor == null) return null;
            var active = GameplayEventManager.Instance?.GetGameplayEventInstance(impactor.Id);
            var smi = active?.smi as LargeImpactorEvent.StatesInstance;
            var entity = smi?.impactorInstance;
            if (entity == null) return null;
            var monitor = entity.GetSMI<LargeImpactorStatus.Instance>();
            if (monitor == null || monitor.Health <= 0) return null;
            float seconds = monitor.TimeRemainingBeforeCollision;
            return float.IsNaN(seconds) || float.IsInfinity(seconds) ? (float?)null : seconds / 600f;
        }

        internal static JObject Read(JObject query)
        {
            bool history = (string)query["group"] == "dashboard_report";
            if (history) McpInput.Only(query, "group", "cycle");
            else McpInput.Only(query, "group");
            var result = history
                ? DashboardReports.Read(query["cycle"] == null ? (int?)null : McpInput.Int(query, "cycle", 1, int.MaxValue))
                : Live();
            result["session"] = Mod.Bridge?.identity.Session;
            result["cycle"] = GameUtil.GetCurrentCycle();
            return result;
        }

        private static JObject Live()
        {
            var result = DashboardInventory.Read();
            result.Merge(DashboardCrew.Read());
            result["colony"] = SaveGame.Instance?.BaseName;
            result["activeWorld"] = ClusterManager.Instance.activeWorldId;
            result["cycleFraction"] = GameClock.Instance.GetCurrentCycleAsPercentage();
            result["paused"] = SpeedControlScreen.Instance.IsPaused;
            result["timeSeconds"] = GameClock.Instance.GetTimeAsDouble();
            result["monitor"] = StockMonitor.Describe();
            result["impactCycles"] = Impact();
            var active = Research.Instance?.GetActiveResearch();
            if (active?.tech != null)
            {
                float progress = active.GetTotalPercentageComplete();
                result["research"] = new JObject {
                    ["id"] = active.tech.Id, ["name"] = STRINGS.UI.StripLinkFormatting(active.tech.Name),
                    ["progress"] = float.IsNaN(progress) || float.IsInfinity(progress) ? (float?)null : progress
                };
            }
            return result;
        }
    }
}
