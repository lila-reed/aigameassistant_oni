using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class Farm
    {
        /// <summary>仅保存读取时的值，避免快照持有原生格或组件。</summary>
        internal sealed class PlantAreaCell
        {
            internal readonly int x, y;
            internal readonly string element;
            internal readonly float massKg, temperatureK;
            internal readonly bool solid, safe;

            internal PlantAreaCell(int x, int y, string element, float massKg, float temperatureK, bool solid, bool safe)
            {
                this.x = x;
                this.y = y;
                this.element = element;
                this.massKg = massKg;
                this.temperatureK = temperatureK;
                this.solid = solid;
                this.safe = safe;
            }
        }

        /// <summary>全区域有效才输出逐格数据。按原生回调规则，仅非实心且元素安全的格参与平均。</summary>
        internal static JObject PlantAreaSnapshot(PlantAreaCell[] cells)
        {
            JObject Unknown() => new JObject {
                ["status"] = "indeterminate", ["cells"] = new JArray(),
                ["acceptedCount"] = JValue.CreateNull(), ["meanAcceptedKg"] = JValue.CreateNull()
            };
            if (cells == null || cells.Length == 0) return Unknown();
            var seen = new HashSet<long>();
            var rows = new JArray();
            double sum = 0;
            int count = 0;
            foreach (PlantAreaCell cell in cells)
            {
                if (cell == null || cell.x < 0 || cell.y < 0 || string.IsNullOrEmpty(cell.element) ||
                    float.IsNaN(cell.massKg) || float.IsInfinity(cell.massKg) || cell.massKg < 0 ||
                    float.IsNaN(cell.temperatureK) || float.IsInfinity(cell.temperatureK) || cell.temperatureK < 0 ||
                    !seen.Add(((long)cell.x << 32) | (uint)cell.y))
                    return Unknown();
                bool accepted = !cell.solid && cell.safe;
                if (accepted)
                {
                    sum += cell.massKg;
                    count++;
                }
                rows.Add(new JObject {
                    ["x"] = cell.x, ["y"] = cell.y, ["element"] = cell.element,
                    ["massKg"] = cell.massKg, ["temperatureK"] = cell.temperatureK,
                    ["solid"] = cell.solid, ["accepted"] = accepted
                });
            }
            return new JObject {
                ["status"] = "valid", ["cells"] = rows, ["acceptedCount"] = count,
                ["meanAcceptedKg"] = count == 0 ? 0 : sum / count
            };
        }

        /// <summary>压力监视停用后仍可能测得气体种类，不能把没有测量解释为适宜或零压。</summary>
        internal static JObject PlantAtmosphereSnapshot(bool sensitive, string state, bool suitable,
            bool lethal, bool? smoothedSafe, bool regionSafe, bool allCellsMustBeSafe,
            float warningLowKg, float lethalLowKg, float warningHighKg, float lethalHighKg,
            string element, float? kg)
        {
            bool valid = element != null && smoothedSafe.HasValue && kg.HasValue &&
                !float.IsNaN(kg.Value) && !float.IsInfinity(kg.Value);
            var result = new JObject {
                ["status"] = !sensitive ? "disabled" : valid ? "valid" : "indeterminate",
                ["pressureSensitive"] = sensitive,
                ["nativeState"] = sensitive && valid ? new JValue(state) : JValue.CreateNull(),
                ["nativeSuitable"] = sensitive && valid ? new JValue(suitable) : JValue.CreateNull(),
                // 原生 IsLethal 还检查元素安全，不表示植株已经死亡。
                ["nativeLethal"] = sensitive && valid ? new JValue(lethal) : JValue.CreateNull(),
                ["smoothedElementsSafe"] = valid ? new JValue(smoothedSafe) : JValue.CreateNull(),
                ["regionElementsSafe"] = valid ? new JValue(regionSafe) : JValue.CreateNull(),
                ["allCellsMustBeSafe"] = allCellsMustBeSafe,
                ["latestAtmoElement"] = valid ? new JValue(element) : JValue.CreateNull(),
                ["nativeSmoothedPressureKg"] = valid ? new JValue(kg) : JValue.CreateNull(),
                ["limits"] = sensitive ? (JToken)new JObject {
                    ["warningLowKg"] = warningLowKg,
                    ["lethalLowKg"] = lethalLowKg,
                    ["warningHighKg"] = warningHighKg,
                    ["lethalHighKg"] = lethalHighKg
                } : JValue.CreateNull()
            };
            return result;
        }
    }
}
