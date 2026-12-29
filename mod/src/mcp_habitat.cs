using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按可见的有效格等权统计。排序相同时用格号固定极值坐标。</summary>
    internal static class HabitatMath
    {
        internal static JToken Temperature(IEnumerable<int> cells, int width, Func<int, float> kelvin)
        {
            var rows = cells.Select(cell => new { cell, temp = kelvin(cell) })
                .Where(p => !float.IsNaN(p.temp) && !float.IsInfinity(p.temp))
                .OrderBy(p => p.temp).ThenBy(p => p.cell).ToArray();
            if (rows.Length == 0) return JValue.CreateNull();
            int mid = rows.Length / 2;
            var cold = rows[0];
            var hot = rows[rows.Length - 1];
            return new JObject
            {
                ["validCellCount"] = rows.Length,
                ["minK"] = cold.temp, ["minAt"] = new JArray(cold.cell % width, cold.cell / width),
                ["medianK"] = ((double)rows[mid].temp + rows[(rows.Length - 1) / 2].temp) / 2,
                ["maxK"] = hot.temp, ["maxAt"] = new JArray(hot.cell % width, hot.cell / width)
            };
        }

        /// <summary>逐占地格重算外界温度。固体也参与，真空与虚空用本体温度代入，不跨过不可见格。</summary>
        internal static JObject TemperatureContact(IEnumerable<int> cells, int width, float bodyK,
            Func<int, bool> visible, Func<int, string> element, Func<int, float> kelvin, Func<int, bool> solid,
            int? anchor = null, bool? facingLeft = null, bool? updateWithFacing = null)
        {
            var items = new JArray();
            int expected = 0, walls = 0, replacements = 0;
            float sum = 0f;
            foreach (int cell in cells)
            {
                expected++;
                if (!visible(cell)) continue;
                string id = element(cell);
                bool substitute = id == "Vacuum" || id == "Void";
                float used = substitute ? bodyK : kelvin(cell);
                if (!Finite(used)) continue;
                bool wall = solid(cell);
                if (wall) walls++;
                if (substitute) replacements++;
                sum += used;
                items.Add(new JObject { ["x"] = cell % width, ["y"] = cell / width, ["element"] = id,
                    ["usedK"] = used, ["solid"] = wall });
            }
            bool partial = expected == 0 || expected != items.Count;
            var result = new JObject
            {
                ["partial"] = partial, ["expected"] = expected, ["sampled"] = items.Count,
                ["solid"] = walls, ["bodySubstitute"] = replacements,
                ["meanK"] = partial ? JValue.CreateNull() : new JValue(sum / expected), ["items"] = items
            };
            if (anchor.HasValue && anchor.Value >= 0 && visible(anchor.Value))
            {
                result["anchorX"] = anchor.Value % width;
                result["anchorY"] = anchor.Value / width;
                if (facingLeft.HasValue) result["facingLeft"] = facingLeft.Value;
                if (updateWithFacing.HasValue) result["updateWithFacing"] = updateWithFacing.Value;
            }
            return result;
        }

        /// <summary>原生热量用 cal，输出统一用 kcal。瞬时变化率不代表满负荷需求。</summary>
        internal static void AddFoodEnergy(JObject row, float calories, float capacity, float? delta, float? metabolism)
        {
            if (!Finite(calories) || !Finite(capacity) || capacity <= 0f) return;
            var energy = new JObject
            {
                ["kcal"] = calories / 1000d,
                ["capacityKcal"] = capacity / 1000d
            };
            if (delta.HasValue && Finite(delta.Value)) energy["rawDeltaKcalPerSecond"] = delta.Value / 1000d;
            if (metabolism.HasValue && Finite(metabolism.Value)) energy["metabolism"] = metabolism.Value;
            row["foodEnergy"] = energy;
        }

        // 标签可能表示整类食物。同条原生记录内去重，不合并不同食谱或行为。
        internal static void AddDietRows(List<JObject> rows, string source, string mode,
            IEnumerable<string> tags, float caloriesPerKg, string product, float ratio, bool solidTile)
        {
            if (tags == null) return;
            foreach (string tag in tags.Where(t => !string.IsNullOrWhiteSpace(t)).Distinct(StringComparer.Ordinal))
            {
                var row = new JObject
                {
                    ["source"] = source, ["mode"] = mode, ["foodTag"] = tag, ["producesSolidTile"] = solidTile
                };
                if (Finite(caloriesPerKg) && caloriesPerKg > 0f) row["kcalPerKg"] = caloriesPerKg / 1000d;
                if (!string.IsNullOrWhiteSpace(product))
                {
                    row["productTag"] = product;
                    if (Finite(ratio) && ratio >= 0f) row["productKgPerKg"] = ratio;
                }
                rows.Add(row);
            }
        }

        internal static void FinishDietPage(JObject result, List<JObject> rows, int offset, int limit)
        {
            var ordered = rows.OrderBy(r => (string)r["source"], StringComparer.Ordinal)
                .ThenBy(r => (string)r["mode"], StringComparer.Ordinal)
                .ThenBy(r => (string)r["foodTag"], StringComparer.Ordinal)
                .ThenBy(r => (string)r["productTag"], StringComparer.Ordinal)
                .ThenBy(r => (double?)r["kcalPerKg"]).ThenBy(r => (double?)r["productKgPerKg"]);
            result["total"] = rows.Count;
            result["items"] = new JArray(ordered.Skip(offset).Take(limit));
            long next = (long)offset + limit;
            result["hasMore"] = next < rows.Count;
            if (next < rows.Count) result["nextOffset"] = (int)next;
            else result.Remove("nextOffset");
        }

        internal static bool Finite(float value) => !float.IsNaN(value) && !float.IsInfinity(value);

        /// <summary>不能由局部样本读出未揭示或超出采样范围的原生腔室总面积。</summary>
        internal static void AddRegion(JObject row, int visible, int total, bool outOfPond)
        {
            if (visible == total && (visible > 0 || outOfPond))
                row["regionSize"] = visible;
            else
                row["sampledRegionCells"] = visible;
        }

        /// <summary>同一格可以叠多只。站位格等权，体温按有读数的个体等权。</summary>
        internal static void AddTemperatures(JObject row, IEnumerable<int> occupiedCells, int width,
            Func<int, float> cellTemperature, IEnumerable<float?> bodyTemperatures)
        {
            int[] cells = occupiedCells.Distinct().ToArray();
            row["occupiedCellCount"] = cells.Length;
            row["occupiedTemperature"] = Temperature(cells, width, cellTemperature);
            var bodies = bodyTemperatures.Where(k => k.HasValue && k.Value > 0 && !float.IsInfinity(k.Value))
                .Select(k => k.Value).OrderBy(k => k).ToArray();
            int n = bodies.Length;
            if (n == 0) return;
            row["bodyTemperature"] = new JObject
            {
                ["knownCount"] = n, ["minK"] = bodies[0], ["maxK"] = bodies[n - 1],
                ["medianK"] = ((double)bodies[n / 2] + bodies[(n - 1) / 2]) / 2
            };
        }

        /// <summary>U60 的 IsHappy 包含下限，IsGlum、IsMisirable 包含上限。</summary>
        internal static string HappinessBand(float value, float happy, float glum, float miserable)
        {
            if (value >= happy) return "happy";
            if (value > glum) return "neutral";
            return value > miserable ? "glum" : "miserable";
        }
    }
}
