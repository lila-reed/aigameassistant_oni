using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>原生容量控件同时用于储物质量和动物只数。先验单位和范围，再修改任何过滤项。</summary>
    internal static class StockQuantity
    {
        internal static float? Read(JObject args, bool animals, bool enabled, float min, float max)
        {
            if (args["capacityKg"] == null && args["creatureLimit"] == null) return null;
            if (animals && args["capacityKg"] != null)
                throw new ArgumentException("动物移取与放生设备仅用 creatureLimit 只数，不接受 capacityKg");
            if (!animals && args["creatureLimit"] != null)
                throw new ArgumentException("普通储物设备不接受 creatureLimit");
            if (!enabled || !(min <= max)) throw new InvalidOperationException("This storage has no native capacity control");
            if (animals) return McpInput.Int(args, "creatureLimit", (int)min, (int)max);

            JToken token = args["capacityKg"];
            if (token.Type != JTokenType.Integer && token.Type != JTokenType.Float)
                throw new ArgumentException("capacityKg must be a finite number");
            float value = (float)token;
            if (float.IsNaN(value) || float.IsInfinity(value) || value < min || value > max)
                throw new ArgumentOutOfRangeException("capacityKg", "capacityKg must be within the native capacity control range");
            return value;
        }

        internal static void DescribeCreatures(JObject row, int current, int maximum, int stored)
        {
            row["capacityUnit"] = "creatures";
            row["creatureLimit"] = current;
            row["minCreatureLimit"] = 0;
            row["maxCreatureLimit"] = maximum;
            row["storedCreatureCount"] = stored;
        }
    }
}
