using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>在同一行或列同时比较两个隔墙面，筛查冷热夹层。只比较可见温差，不估算热流。</summary>
    internal static class ThermalBands
    {
        private const int MinimumSpan = 3;
        private const double MinimumGapK = 8;

        private sealed class Edge
        {
            internal int Inside, Outside;
            internal RoomHeat.Cell Origin, Destination;
            internal object Key => Destination.RoomKey;
            internal List<string> Wall;
            internal double Gap => (double)Origin.Kelvin.Value - Destination.Kelvin.Value;

            internal JObject Describe(int width) => RoomHeat.Pair(Inside, Outside, width, Origin, Destination, Wall);
        }

        private sealed class Section
        {
            internal int At;
            internal Edge Low, High;
            internal double Gap => Math.Min(Math.Abs(Low.Gap), Math.Abs(High.Gap));
        }

        private static bool Interior(RoomHeat.Cell value) =>
            value != null && value.SameRoom && value.Barrier == null && RoomHeat.Valid(value.Kelvin);

        private static Edge Face(int inside, int step, int width, Func<int, RoomHeat.Cell> sample)
        {
            var wall = new List<string>(3);
            for (int i = 1; i <= 4; i++)
            {
                int c = inside + i * step;
                if (c < 0 || (Math.Abs(step) == 1 && c / width != inside / width)) return null;
                var cell = sample(c);
                if (cell == null || cell.SameRoom) return null;
                if (cell.Barrier != null) { wall.Add(cell.Barrier); continue; }
                if (wall.Count == 0 || cell.RoomKey == null || !RoomHeat.Valid(cell.Kelvin)) return null;
                return new Edge {
                    Inside = inside, Outside = c, Origin = sample(inside), Destination = cell, Wall = wall
                };
            }
            return null;
        }

        internal static JArray Read(IEnumerable<int> room, int width, Func<int, RoomHeat.Cell> sample)
        {
            var output = new JArray();
            if (width < 2) return output;
            var cells = new HashSet<int>(room.Where(c => c >= 0 && Interior(sample(c))));
            foreach (bool vertical in new[] { true, false })
            {
                int step = vertical ? width : 1;
                // 只合并相同两间外室、内侧两面齐平的相邻测线，避免错层或拐角拼接。
                var spans = new Dictionary<(object a, object b, int lo, int hi, bool warm), List<Section>>();
                foreach (int c in cells)
                {
                    if ((!vertical && c % width == 0) || cells.Contains(c - step)) continue;
                    var low = Face(c, -step, width, sample);
                    if (low == null) continue;
                    int end = c;
                    while ((vertical || end % width != width - 1) && cells.Contains(end + step)) end += step;
                    var high = Face(end, step, width, sample);
                    if (high == null || Equals(low.Key, high.Key)) continue;
                    var section = new Section { At = vertical ? c % width : c / width, Low = low, High = high };
                    if (section.Gap < MinimumGapK || Math.Sign(low.Gap) != Math.Sign(high.Gap)) continue;
                    var key = (low.Key, high.Key, vertical ? c / width : c % width,
                        vertical ? end / width : end % width, low.Gap > 0);
                    if (!spans.TryGetValue(key, out var entries)) spans[key] = entries = new List<Section>();
                    entries.Add(section);
                }
                foreach (bool warm in new[] { true, false })
                {
                    int from = 0, span = 0;
                    Section representative = null;
                    foreach (var pair in spans)
                    {
                        if (pair.Key.warm != warm || pair.Value.Count < MinimumSpan) continue;
                        var lines = pair.Value.OrderBy(s => s.At).ToArray();
                        for (int start = 0, last; start < lines.Length; start = last + 1)
                        {
                            var weak = lines[start];
                            last = start;
                            while (last + 1 < lines.Length && lines[last + 1].At == lines[last].At + 1)
                            {
                                last++;
                                if (lines[last].Gap < weak.Gap) weak = lines[last];
                            }
                            int length = last - start + 1;
                            if (length < MinimumSpan || length < span) continue;
                            if (length == span && (weak.Gap < representative.Gap ||
                                (weak.Gap == representative.Gap && weak.Low.Inside >= representative.Low.Inside))) continue;
                            from = lines[start].At;
                            span = length;
                            representative = weak;
                        }
                    }
                    if (representative == null) continue;
                    output.Add(new JObject {
                        ["axis"] = vertical ? "y" : "x", ["middle"] = warm ? "warmer" : "colder",
                        ["from"] = from, ["to"] = from + span - 1, ["span"] = span,
                        ["minimumGapK"] = representative.Gap, ["sampleAt"] = representative.At,
                        ["low"] = representative.Low.Describe(width), ["high"] = representative.High.Describe(width)
                    });
                }
            }
            return output;
        }
    }
}
