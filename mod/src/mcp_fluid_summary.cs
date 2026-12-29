using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按同一可见矩形里的实际物质分组。通气砖中的气体也占库存，不能只看房间号。</summary>
    internal sealed class FluidSummary
    {
        internal sealed class Sample
        {
            internal string Element, State;
            internal float Kg, Kelvin, SpecificHeat;
            internal bool Permeable;
        }

        private static bool Valid(string state, float kg) =>
            kg > 0f && !float.IsInfinity(kg) && (state == "liquid" || state == "gas");

        /// <summary>只计算框内同一气液元素的四邻接分量。边缘不向框外或迷雾探测。</summary>
        internal static JObject FromCenter(int width, int left, int bottom, int right, int top, int cx, int cy,
            Func<int, bool> visible, Func<int, Sample> sample)
        {
            if (left < 0 || bottom < 0 || right > width || cx < left || cx >= right || cy < bottom || cy >= top)
                throw new ArgumentOutOfRangeException(nameof(cx), "中心格必须在观测范围内");
            int origin = cy * width + cx;
            if (!visible(origin)) return new JObject { ["status"] = "unobserved" };
            var start = sample(origin);
            if (start == null || string.IsNullOrEmpty(start.Element) || !Valid(start.State, start.Kg))
                return new JObject { ["status"] = "empty" };

            var summary = new FluidSummary();
            int minX = cx, maxX = cx, minY = cy, maxY = cy, boundary = 0, unseen = 0;
            var pending = new Queue<int>();
            var seen = new HashSet<int>();
            void Include(int cell, Sample value)
            {
                summary.Add(cell, value.Element, value.State, value.Kg, value.Kelvin, value.Permeable);
                pending.Enqueue(cell);
            }
            void Visit(int x, int y)
            {
                if (x < left || x >= right || y < bottom || y >= top) { boundary++; return; }
                int cell = y * width + x;
                if (!visible(cell)) { unseen++; return; }
                if (!seen.Add(cell)) return;
                var value = sample(cell);
                if (value == null || value.Element != start.Element || value.State != start.State ||
                    !Valid(value.State, value.Kg)) return;
                Include(cell, value);
                minX = Math.Min(minX, x); maxX = Math.Max(maxX, x);
                minY = Math.Min(minY, y); maxY = Math.Max(maxY, y);
            }
            seen.Add(origin);
            Include(origin, start);
            while (pending.Count > 0)
            {
                int cell = pending.Dequeue(), x = cell % width, y = cell / width;
                Visit(x - 1, y); Visit(x + 1, y); Visit(x, y - 1); Visit(x, y + 1);
            }
            var result = (JObject)summary.Rows(width)[0];
            result["status"] = "measured";
            result["leftX"] = minX; result["rightX"] = maxX;
            result["bottomY"] = minY; result["topY"] = maxY;
            result["boundaryEdges"] = boundary;
            result["unseenEdges"] = unseen;
            result["partial"] = boundary != 0 || unseen != 0;
            AddCapacity(result, start.SpecificHeat);
            return result;
        }

        private static void AddCapacity(JObject row, float specific)
        {
            if (!(specific > 0f) || float.IsInfinity(specific)) return;
            row["specificHeatCapacity"] = specific;
            row["heatCapacityKDTUPerK"] = (double)row["kg"] * specific;
        }

        /// <summary>仅取调用方已确认可见的格。混合水域按各元素本身的质量和比热分别计算。</summary>
        internal static JArray ForCells(int width, IEnumerable<int> cells, Func<int, Sample> sample)
        {
            var summary = new FluidSummary();
            var capacities = new Dictionary<string, float>(StringComparer.Ordinal);
            foreach (int cell in cells)
            {
                var s = sample(cell);
                if (s == null || string.IsNullOrEmpty(s.Element) || !Valid(s.State, s.Kg)) continue;
                summary.Add(cell, s.Element, s.State, s.Kg, s.Kelvin, s.Permeable);
                capacities[s.Element] = s.SpecificHeat;
            }
            var rows = summary.Rows(width);
            foreach (JObject row in rows) AddCapacity(row, capacities[(string)row["element"]]);
            return rows;
        }

        private sealed class Bucket
        {
            internal string State;
            internal int Cells, PermeableCells, HottestCell, ColdestCell;
            internal float MaxK, MinK;
            internal double Kg, PermeableKg, KgK, MeasuredKg;
        }

        private readonly SortedDictionary<string, Bucket> elements = new SortedDictionary<string, Bucket>(StringComparer.Ordinal);

        internal void Add(int cell, string element, string state, float kg, float kelvin, bool permeable)
        {
            if (!Valid(state, kg)) return;
            if (!elements.TryGetValue(element, out var bucket))
            {
                bucket = new Bucket { State = state };
                elements.Add(element, bucket);
            }
            bucket.Cells++;
            bucket.Kg += kg;
            if (permeable)
            {
                bucket.PermeableCells++;
                bucket.PermeableKg += kg;
            }
            if (!(kelvin > 0f) || float.IsInfinity(kelvin)) return;
            if (bucket.MeasuredKg == 0 || kelvin > bucket.MaxK || (kelvin == bucket.MaxK && cell < bucket.HottestCell))
            {
                bucket.HottestCell = cell;
                bucket.MaxK = kelvin;
            }
            if (bucket.MeasuredKg == 0 || kelvin < bucket.MinK || (kelvin == bucket.MinK && cell < bucket.ColdestCell))
            {
                bucket.ColdestCell = cell;
                bucket.MinK = kelvin;
            }
            bucket.KgK += (double)kg * kelvin;
            bucket.MeasuredKg += kg;
        }

        internal JArray Rows(int width)
        {
            var rows = new JArray();
            foreach (var pair in elements)
            {
                var b = pair.Value;
                var row = new JObject
                {
                    ["element"] = pair.Key, ["state"] = b.State, ["cells"] = b.Cells, ["kg"] = b.Kg,
                    ["permeableCells"] = b.PermeableCells, ["permeableKg"] = b.PermeableKg,
                    ["measuredKg"] = b.MeasuredKg
                };
                if (b.MeasuredKg > 0)
                {
                    row["massWeightedK"] = b.KgK / b.MeasuredKg;
                    row["minK"] = b.MinK;
                    row["maxK"] = b.MaxK;
                    row["minAt"] = new JArray(b.ColdestCell % width, b.ColdestCell / width);
                    row["maxAt"] = new JArray(b.HottestCell % width, b.HottestCell / width);
                }
                rows.Add(row);
            }
            return rows;
        }
    }
}
