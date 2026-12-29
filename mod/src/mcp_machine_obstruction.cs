using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>分别报告当前埋藏标志和占地实心格。未能检查的格子不能作净空证明。</summary>
    internal static class MachineObstruction
    {
        // U60 Floodable 逐占地格检查本元素的默认格质量。机器缓存状态与这次逐格读数可能相差一个事件。
        internal const float FloodFraction = 0.35f;
        internal static JObject Flooding(int[] cells, bool flooded, int width,
            Func<int, bool> visible, Func<int, bool> liquid, Func<int, bool> substantial, Func<int, string> element,
            Func<int, float> massKg, Func<int, float> defaultKg, Func<int, float> temperatureK)
        {
            if (width <= 0) throw new ArgumentOutOfRangeException(nameof(width));
            var seen = new HashSet<int>();
            var samples = new JArray();
            bool partial = cells == null || cells.Length == 0;
            int count = 0, wet = 0;
            foreach (int cell in cells ?? Array.Empty<int>())
            {
                if (!seen.Add(cell)) continue;
                if (cell < 0 || !visible(cell)) { partial = true; continue; }
                count++;
                if (!liquid(cell)) continue;
                bool hit = substantial(cell);
                if (hit) wet++;
                float threshold = defaultKg(cell) * FloodFraction;
                samples.Add(new JObject
                {
                    ["x"] = cell % width, ["y"] = cell / width, ["element"] = element(cell),
                    ["massKg"] = massKg(cell), ["temperatureK"] = temperatureK(cell),
                    ["thresholdKg"] = threshold, ["substantial"] = hit
                });
            }
            return new JObject
            {
                ["flooded"] = flooded, ["partial"] = partial, ["checkedCells"] = count,
                ["substantialCells"] = wet, ["liquidCells"] = samples
            };
        }

        internal static bool Blocks(bool solidElement, bool foundation) => solidElement && !foundation;

        internal static JObject Project(int[] cells, bool entombed, int width,
            Func<int, bool> visible, Func<int, bool> solid, Func<int, string> element,
            Func<int, float> massKg, Func<int, float> temperatureK)
        {
            if (width <= 0) throw new ArgumentOutOfRangeException(nameof(width));
            var seen = new HashSet<int>();
            var blocks = new JArray();
            bool partial = cells == null || cells.Length == 0;
            int count = 0;
            foreach (int cell in cells ?? Array.Empty<int>())
            {
                if (!seen.Add(cell)) continue;
                if (cell < 0 || !visible(cell)) { partial = true; continue; }
                count++;
                if (!solid(cell)) continue;
                blocks.Add(new JObject
                {
                    ["x"] = cell % width, ["y"] = cell / width, ["element"] = element(cell),
                    ["massKg"] = massKg(cell), ["temperatureK"] = temperatureK(cell)
                });
            }
            return new JObject
            {
                ["entombed"] = entombed, ["partial"] = partial, ["checkedCells"] = count,
                ["obstructed"] = blocks.Count == 0 && partial ? JValue.CreateNull() : new JValue(blocks.Count > 0),
                ["solidCells"] = blocks
            };
        }
    }
}
