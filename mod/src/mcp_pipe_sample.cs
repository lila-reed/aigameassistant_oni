using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>一次相邻管格转移。原生 lastFlowInfo 只保留同一步中最先那次。</summary>
    internal readonly struct PipeTransfer
    {
        internal readonly int Direction;
        internal readonly string Element;
        internal readonly float MassKg, TemperatureK;
        internal PipeTransfer(int direction, string element, float massKg, float temperatureK)
        {
            Direction = direction;
            Element = element;
            MassKg = massKg;
            TemperatureK = temperatureK;
        }
    }

    /// <summary>累积每次管网刷新中可无歧义观察到的出流包。</summary>
    internal sealed class PipeSampleTotals
    {
        private sealed class Outflow
        {
            internal long Packets;
            internal double MassKg;
            internal double MassTimesKelvin;
            internal double MinTemperatureK;
            internal double MaxTemperatureK;
        }

        private readonly Dictionary<(int Direction, string Element), Outflow> outflows =
            new Dictionary<(int Direction, string Element), Outflow>();
        private long steps;
        private long idleSteps;
        private long ambiguousSteps;
        private long transferSteps;

        private long multiTransferSteps;
        private long additionalTransfers;

        private readonly PipeSampleWindow recent = new PipeSampleWindow();

        /// <summary>在流体管网 EndFrame 处同时记录累计与有界回看。两者使用同一套接纳规则。</summary>
        internal void Observe(double gameSeconds, int permitted, int firstDirection, float firstMassKg,
            IReadOnlyList<PipeTransfer> transfers)
        {
            long before = ambiguousSteps;
            RecordStep(permitted, firstDirection, firstMassKg, transfers);
            recent.Record(gameSeconds, ambiguousSteps != before, transfers);
        }

        internal JObject Window(PipeWindowRequest request, string meterId) => recent.Read(request, meterId);

        /// <summary>一次管网刷新可以多次调用同方向的相邻转移。先核对原生首笔，再按整步提交。</summary>
        internal void RecordStep(int permitted, int firstDirection, float firstMassKg, IReadOnlyList<PipeTransfer> transfers)
        {
            int count = transfers.Count;
            if (count == 0)
            {
                Record(permitted, firstDirection, null, firstMassKg, 0f);
                return;
            }
            PipeTransfer first = transfers[0];
            if (!Single(firstDirection) || first.Direction != firstDirection || first.MassKg != firstMassKg)
            {
                steps++;
                ambiguousSteps++;
                return;
            }
            if (count == 1)
            {
                Record(permitted, first.Direction, first.Element, first.MassKg, first.TemperatureK);
                return;
            }
            steps++;
            if (!Single(permitted) || string.IsNullOrWhiteSpace(first.Element))
            {
                ambiguousSteps++;
                return;
            }
            double mass = 0d, weighted = 0d;
            float low = float.MaxValue, high = 0f;
            for (int i = 0; i < count; i++)
            {
                PipeTransfer part = transfers[i];
                if (part.Direction != permitted || part.Element != first.Element ||
                    !Valid(part.MassKg, part.TemperatureK))
                {
                    ambiguousSteps++;
                    return;
                }
                mass += part.MassKg;
                weighted += (double)part.MassKg * part.TemperatureK;
                low = Math.Min(low, part.TemperatureK);
                high = Math.Max(high, part.TemperatureK);
            }
            Commit(permitted, first.Element, count, mass, weighted, low, high);
        }

        private static bool Single(int mask) => mask == 1 || mask == 2 || mask == 4 || mask == 8;
        private static bool Valid(float massKg, float temperatureK) =>
            IsFinite(massKg) && massKg > 0f && IsFinite(temperatureK) && temperatureK > 0f;

        /// <summary>单笔或空步。方向与允许位均使用左 1、右 2、上 4、下 8。</summary>
        internal void Record(int permitted, int direction, string element, float massKg, float temperatureK)
        {
            steps++;
            if ((permitted == 0 || Single(permitted)) && direction == 0 && massKg == 0f)
            {
                idleSteps++;
                return;
            }
            if (!Single(permitted) || direction != permitted || string.IsNullOrWhiteSpace(element) ||
                !Valid(massKg, temperatureK))
            {
                ambiguousSteps++;
                return;
            }
            Commit(direction, element, 1, massKg, (double)massKg * temperatureK, temperatureK, temperatureK);
        }

        private void Commit(int direction, string element, int count, double mass, double weighted, float low, float high)
        {
            var key = (Direction: direction, Element: element);
            outflows.TryGetValue(key, out Outflow current);
            double totalMass = (current?.MassKg ?? 0d) + mass;
            double totalWeighted = (current?.MassTimesKelvin ?? 0d) + weighted;
            if (!IsFinite(totalMass) || !IsFinite(totalWeighted) ||
                (current?.Packets ?? 0) > long.MaxValue - count || transferSteps == long.MaxValue ||
                additionalTransfers > long.MaxValue - (count - 1))
            {
                ambiguousSteps++;
                return;
            }
            if (current == null)
            {
                current = new Outflow { MinTemperatureK = low, MaxTemperatureK = high };
                outflows.Add(key, current);
            }
            current.Packets += count;
            current.MassKg = totalMass;
            current.MassTimesKelvin = totalWeighted;
            current.MinTemperatureK = Math.Min(current.MinTemperatureK, low);
            current.MaxTemperatureK = Math.Max(current.MaxTemperatureK, high);
            transferSteps++;
            if (count > 1)
            {
                multiTransferSteps++;
                additionalTransfers += count - 1;
            }
        }

        /// <summary>返回独立 JSON 快照，按方向数值和元素序号稳定排序。</summary>
        internal JObject Snapshot()
        {
            var rows = outflows
                .OrderBy(pair => pair.Key.Direction)
                .ThenBy(pair => pair.Key.Element, StringComparer.Ordinal)
                .Select(item =>
                {
                    int direction = item.Key.Direction;
                    string element = item.Key.Element;
                    Outflow value = item.Value;
                    return new JObject
                    {
                        ["direction"] = direction,
                        ["element"] = element,
                        ["packets"] = value.Packets,
                        ["massKg"] = value.MassKg,
                        ["massTimesKelvin"] = value.MassTimesKelvin,
                        ["averageTemperatureK"] = value.MassTimesKelvin / value.MassKg,
                        ["minTemperatureK"] = value.MinTemperatureK,
                        ["maxTemperatureK"] = value.MaxTemperatureK
                    };
                });

            return new JObject
            {
                ["steps"] = steps,
                ["idleSteps"] = idleSteps,
                ["ambiguousSteps"] = ambiguousSteps,
                ["transferSteps"] = transferSteps,
                ["multiTransferSteps"] = multiTransferSteps,
                ["additionalTransfers"] = additionalTransfers,
                ["outflows"] = new JArray(rows)
            };
        }

        private static bool IsFinite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
