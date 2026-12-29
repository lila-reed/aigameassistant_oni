using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class Farm
    {
        /// <summary>开壳状态与成熟状态独立读取，不能据此认定已收获。</summary>
        internal static JObject ClamHarvestSnapshot(bool? grown, bool? closedAndReady)
        {
            string stage = !grown.HasValue ? "unknown" : !grown.Value ? "immature"
                : !closedAndReady.HasValue ? "unknown" : closedAndReady.Value ? "needs_opening" : "opened";
            return new JObject {
                ["stage"] = stage,
                ["closedAndReady"] = grown == true && closedAndReady.HasValue
                    ? new JValue(closedAndReady.Value) : JValue.CreateNull(),
                ["grown"] = grown.HasValue ? new JValue(grown.Value) : JValue.CreateNull()
            };
        }
    }
}
