using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>只在现有管表上回看一段出流。表号和步号配对，防止换管后把两段计量接在一起。</summary>
    internal sealed class PipeWindowRequest
    {
        internal string MeterId;
        internal int AfterStep;
        internal double? ThresholdK;

        internal static PipeWindowRequest Read(JObject query)
        {
            if (query["afterStep"] == null && query["meterId"] == null && query["thresholdK"] == null)
                return null;
            var request = new PipeWindowRequest
            {
                MeterId = McpInput.Text(query, "meterId"),
                AfterStep = McpInput.Int(query, "afterStep", 0, int.MaxValue)
            };
            var k = query["thresholdK"];
            if (k != null)
            {
                if ((k.Type != JTokenType.Integer && k.Type != JTokenType.Float) ||
                    !((double)k >= 0d && (double)k <= 1000000d))
                    throw new ArgumentException("pipe_meter thresholdK 需要 0 到 1000000 之间的开尔文数值");
                request.ThresholdK = (double)k;
            }
            return request;
        }
    }

    /// <summary>保留最近的管网刷新，同一步同向同元素可有多笔。仅回读时按用户温度分界汇总。</summary>
    internal sealed class PipeSampleWindow
    {
        internal const int Capacity = 2048;

        private struct Sample
        {
            internal double Time, Mass;
            internal float Low, High;
            internal string Element;
            internal int Direction, Packets;
            internal bool Ambiguous;
        }

        private sealed class Summary
        {
            internal long Packets;
            internal int Steps, BelowSteps, AboveSteps;
            internal double Mass, First, Last, AtLow, AtHigh, FirstBelow, FirstAbove;
            internal float Low, High;

            internal void Include(Sample s, double? threshold)
            {
                if (Steps == 0) First = s.Time;
                if (Steps == 0 || s.Low < Low) { Low = s.Low; AtLow = s.Time; }
                if (Steps == 0 || s.High > High) { High = s.High; AtHigh = s.Time; }
                Last = s.Time;
                Steps++;
                Packets += s.Packets;
                Mass += s.Mass;
                if (!threshold.HasValue) return;
                if (s.Low < threshold.Value && BelowSteps++ == 0) FirstBelow = s.Time;
                if (s.High > threshold.Value && AboveSteps++ == 0) FirstAbove = s.Time;
            }

            internal JObject Row(int direction, string element, bool threshold)
            {
                var row = new JObject
                {
                    ["direction"] = direction, ["element"] = element,
                    ["transferSteps"] = Steps, ["packets"] = Packets, ["massKg"] = Mass,
                    ["firstGameSeconds"] = First, ["lastGameSeconds"] = Last,
                    ["minTemperatureK"] = Low, ["minGameSeconds"] = AtLow,
                    ["maxTemperatureK"] = High, ["maxGameSeconds"] = AtHigh
                };
                if (threshold)
                {
                    row["belowSteps"] = BelowSteps;
                    row["aboveSteps"] = AboveSteps;
                    if (BelowSteps > 0) row["firstBelowGameSeconds"] = FirstBelow;
                    if (AboveSteps > 0) row["firstAboveGameSeconds"] = FirstAbove;
                }
                return row;
            }
        }

        private readonly Sample[] ring = new Sample[Capacity];
        private long steps;

        // 先由 PipeSampleTotals 按原生首笔、方向和物质核准。被拒绝的刷新只计歧义，不保留其中看似正确的包。
        internal void Record(double seconds, bool ambiguous, IReadOnlyList<PipeTransfer> accepted)
        {
            var item = new Sample { Time = seconds, Ambiguous = ambiguous };
            if (!ambiguous && accepted.Count > 0)
            {
                item.Element = accepted[0].Element;
                item.Direction = accepted[0].Direction;
                item.Packets = accepted.Count;
                item.Low = item.High = accepted[0].TemperatureK;
                for (int i = 0; i < accepted.Count; i++)
                {
                    var part = accepted[i];
                    item.Low = Math.Min(item.Low, part.TemperatureK);
                    item.High = Math.Max(item.High, part.TemperatureK);
                    item.Mass += part.MassKg;
                }
            }
            ring[steps % Capacity] = item;
            steps++;
        }

        internal JObject Read(PipeWindowRequest request, string meterId)
        {
            long from = request.AfterStep;
            long oldest = Math.Max(0L, steps - Capacity);
            var row = new JObject
            {
                ["afterStep"] = from, ["throughStep"] = steps, ["oldestAfterStep"] = oldest
            };
            string error = request.MeterId != meterId ? "meterChanged" :
                from < oldest ? "expired" : from > steps ? "futureStep" : null;
            row["available"] = error == null;
            if (error != null)
            {
                row["reason"] = error;
                return row;
            }

            int idle = 0, ambiguous = 0;
            var groups = new Dictionary<(int Direction, string Element), Summary>();
            for (long n = from; n < steps; n++)
            {
                Sample s = ring[n % Capacity];
                if (s.Ambiguous) { ambiguous++; continue; }
                if (s.Packets == 0) { idle++; continue; }
                var key = (s.Direction, s.Element);
                if (!groups.TryGetValue(key, out Summary summary))
                    groups.Add(key, summary = new Summary());
                summary.Include(s, request.ThresholdK);
            }
            row["steps"] = steps - from;
            row["idleSteps"] = idle;
            row["ambiguousSteps"] = ambiguous;
            row["transferSteps"] = steps - from - idle - ambiguous;
            if (from < steps)
            {
                row["firstStepGameSeconds"] = ring[from % Capacity].Time;
                row["lastStepGameSeconds"] = ring[(steps - 1) % Capacity].Time;
            }
            if (request.ThresholdK.HasValue) row["thresholdK"] = request.ThresholdK.Value;
            row["outflows"] = new JArray(groups.OrderBy(p => p.Key.Direction)
                .ThenBy(p => p.Key.Element, StringComparer.Ordinal)
                .Select(p => p.Value.Row(p.Key.Direction, p.Key.Element, request.ThresholdK.HasValue)));
            return row;
        }
    }
}
