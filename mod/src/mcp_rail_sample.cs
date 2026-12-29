using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>一个原生固体载荷的读数，瞬时对象号与存档实例号同时匹配才追为同一包。</summary>
    internal readonly struct RailLoad
    {
        internal readonly int Id, SessionObjectId;
        internal readonly string Element;
        internal readonly float Kg, Kelvin, Capacity;
        internal RailLoad(int id, int sessionObjectId, string element, float kg, float kelvin, float capacity)
        {
            Id = id;
            SessionObjectId = sessionObjectId;
            Element = element;
            Kg = kg;
            Kelvin = kelvin;
            Capacity = capacity;
        }

        private static bool Positive(float v) => v > 0 && !float.IsInfinity(v);
        internal bool Valid => Id > 0 && SessionObjectId != 0 && !string.IsNullOrWhiteSpace(Element) &&
            Positive(Kg) && Positive(Kelvin) && Positive(Capacity);
        internal bool SameObject(RailLoad other) => Id == other.Id && SessionObjectId == other.SessionObjectId;
        internal bool SameAmount(RailLoad other) => Element == other.Element && Kg == other.Kg && Capacity == other.Capacity;
    }

    /// <summary>固体管网每轮位移后、设备回调后各读一次。只配对 A 先出现、B 后出现且未见质量或物质改变的同号货。</summary>
    internal sealed class RailSampleTotals
    {
        private const int History = 6;
        private const int MaxSteps = 1800;
        private readonly Dictionary<(int, int), (RailLoad Load, double Time, long Step, string Phase)> pending =
            new Dictionary<(int, int), (RailLoad, double, long, string)>();
        private readonly Queue<(int Id, int ObjectId, long Step)> expiry = new Queue<(int, int, long)>();
        private readonly Queue<JObject> recent = new Queue<JObject>();
        private RailLoad? lastA, lastB;
        private bool needBaseline = true;
        private long steps, unreadable, arrivalsA, arrivalsB, missedB, changed, expired, replaced, matched, sameStep;
        private double kg, kgKIn, kgKOut, absorbed;

        private static bool NewVisit(RailLoad load, RailLoad? last) =>
            !last.HasValue || !load.SameObject(last.Value);

        private static bool Readable(RailLoad? a, RailLoad? b) =>
            (!a.HasValue || a.Value.Valid) && (!b.HasValue || b.Value.Valid) &&
            (!a.HasValue || !b.HasValue || !a.Value.SameObject(b.Value));

        internal void Prime(RailLoad? a, RailLoad? b)
        {
            if (!Readable(a, b)) { needBaseline = true; return; }
            lastA = a;
            lastB = b;
            needBaseline = false;
        }

        // 每次原生位移计一步。桥等设备会在位移之后的同一步搬运，入口有可能只在回调前
        // 可见，出口只在回调后可见。两次读数使用同一时钟，整步有歧义时一并丢弃。
        internal void RecordStep(double seconds, RailLoad? a, RailLoad? b, RailLoad? afterA, RailLoad? afterB)
        {
            steps++;
            if (double.IsNaN(seconds) || double.IsInfinity(seconds) || seconds < 0 ||
                !Readable(a, b) || !Readable(afterA, afterB))
            {
                unreadable++;
                pending.Clear();
                expiry.Clear();
                needBaseline = true;
                return;
            }
            if (needBaseline) { Prime(afterA, afterB); return; }
            while (expiry.Count > 0 && steps - expiry.Peek().Step > MaxSteps)
            {
                var old = expiry.Dequeue();
                var key = (old.Id, old.ObjectId);
                if (pending.TryGetValue(key, out var p) && p.Step == old.Step)
                {
                    pending.Remove(key);
                    expired++;
                }
            }
            Visit(seconds, a, b, "rail");
            Visit(seconds, afterA, afterB, "device");
        }

        private void Visit(double seconds, RailLoad? a, RailLoad? b, string phase)
        {
            if (a.HasValue)
            {
                var load = a.Value;
                var key = (load.Id, load.SessionObjectId);
                if (NewVisit(load, lastA))
                {
                    arrivalsA++;
                    if (pending.ContainsKey(key)) replaced++;
                    pending[key] = (load, seconds, steps, phase);
                    expiry.Enqueue((load.Id, load.SessionObjectId, steps));
                }
                else if (pending.TryGetValue(key, out var prior) && !load.SameAmount(prior.Load))
                {
                    pending.Remove(key);
                    changed++;
                }
            }
            if (b.HasValue && NewVisit(b.Value, lastB))
            {
                arrivalsB++;
                var load = b.Value;
                var key = (load.Id, load.SessionObjectId);
                if (!pending.TryGetValue(key, out var entry)) missedB++;
                else
                {
                    pending.Remove(key);
                    if (entry.Step == steps) sameStep++;
                    else if (!load.SameAmount(entry.Load) || seconds <= entry.Time) changed++;
                    else
                    {
                        double q = (double)load.Kg * load.Capacity * ((double)load.Kelvin - entry.Load.Kelvin);
                        kg += load.Kg;
                        kgKIn += (double)load.Kg * entry.Load.Kelvin;
                        kgKOut += (double)load.Kg * load.Kelvin;
                        absorbed += q;
                        matched++;
                        recent.Enqueue(new JObject {
                            ["id"] = load.Id, ["sessionObjectId"] = load.SessionObjectId, ["element"] = load.Element,
                            ["massKg"] = load.Kg, ["specificHeatCapacity"] = load.Capacity,
                            ["fromGameSeconds"] = entry.Time, ["toGameSeconds"] = seconds,
                            ["fromPhase"] = entry.Phase, ["toPhase"] = phase,
                            ["fromK"] = entry.Load.Kelvin, ["toK"] = load.Kelvin, ["absorbedKDTU"] = q
                        });
                        if (recent.Count > History) recent.Dequeue();
                    }
                }
            }
            lastA = a;
            lastB = b;
        }

        internal JObject Snapshot() => new JObject {
            ["steps"] = steps, ["unreadableSteps"] = unreadable, ["fromVisits"] = arrivalsA,
            ["toVisits"] = arrivalsB, ["unmatchedTo"] = missedB, ["changedPairs"] = changed,
            ["expiredFrom"] = expired, ["repeatedFrom"] = replaced, ["sameStepPairs"] = sameStep, ["pendingFrom"] = pending.Count,
            ["matched"] = matched, ["massKg"] = kg, ["fromKgK"] = kgKIn, ["toKgK"] = kgKOut,
            ["absorbedKDTU"] = absorbed, ["recent"] = new JArray(recent)
        };
    }
}
