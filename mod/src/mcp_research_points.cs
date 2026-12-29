using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static class ResearchPoints
    {
        internal static JObject Spent(Dictionary<string, float> costs, Dictionary<string, float> points, bool requireInvestment)
        {
            if (costs == null || points == null) return null;
            var spent = new JObject();
            bool invested = false;
            foreach (var cost in costs)
            {
                if (string.IsNullOrEmpty(cost.Key) || cost.Value <= 0 || float.IsNaN(cost.Value) || float.IsInfinity(cost.Value)
                    || !points.TryGetValue(cost.Key, out float value) || value < 0 || float.IsNaN(value) || float.IsInfinity(value)) continue;
                spent[cost.Key] = value;
                invested |= value > 0;
            }
            return spent.Count == 0 || (requireInvestment && !invested) ? null : spent;
        }
    }
}
