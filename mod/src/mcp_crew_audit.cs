using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>仅本次加载期间有效。独立累计次数，最近事件环形窗口淘汰时不丢失早期事故。</summary>
    internal sealed class McpCrewAudit
    {
        private readonly string meterId = Guid.NewGuid().ToString("N");
        private readonly Queue<JObject> events = new Queue<JObject>();
        private readonly Dictionary<int,JObject> crew = new Dictionary<int,JObject>();
        private int floorSleep, accidents, stressBreaks, deaths, faults, bedSleep, toilets, total;
        private double? since;
        private double meatKg, meatKcal;
        private JObject firstIncident;

        internal void Observe(double time) { if (!since.HasValue) since = time; }
        internal void Fault() { faults++; }
        internal void Add(string kind, int id, double time, int world, int x, int y, string source,
            double kg = 0, double kcal = 0)
        {
            Observe(time);
            bool incident = false;
            switch (kind)
            {
                case "floorSleep": floorSleep++; incident = true; break;
                case "accident": accidents++; incident = true; break;
                case "stressBreak": stressBreaks++; incident = true; break;
                case "death": deaths++; incident = true; break;
                case "bedSleep": bedSleep++; break;
                case "toilet": toilets++; break;
                case "suitedWork": break;
                case "hatchMeat": meatKg += kg; meatKcal += kcal; break;
                default: throw new ArgumentException("Unknown crew event");
            }
            var entry = new JObject { ["kind"] = kind, ["id"] = id, ["time"] = time,
                ["world"] = world, ["x"] = x, ["y"] = y, ["source"] = source };
            if (incident && firstIncident == null) firstIncident = entry;
            if (kind == "hatchMeat") { entry["kg"] = kg; entry["kcal"] = kcal; }
            else
            {
                if (!crew.TryGetValue(id, out var member)) crew[id] = member = new JObject { ["id"] = id };
                member[kind] = (int?)member[kind] + 1 ?? 1;
                member["last_" + kind] = entry;
            }
            if (events.Count >= 32) events.Dequeue();
            events.Enqueue(entry);
            total++;
        }

        internal JObject Read(double time, bool details)
        {
            Observe(time);
            var result = new JObject {
                ["meterId"] = meterId, ["since"] = since, ["time"] = time, ["faults"] = faults,
                ["incidents"] = floorSleep + accidents + stressBreaks + deaths, ["floorSleep"] = floorSleep,
                ["accidents"] = accidents, ["stressBreaks"] = stressBreaks, ["deaths"] = deaths,
                ["bedSleep"] = bedSleep, ["toilets"] = toilets, ["hatchMeatKg"] = meatKg,
                ["hatchMeatKcal"] = meatKcal, ["firstIncident"] = firstIncident?.DeepClone(), ["total"] = total
            };
            if (details)
            {
                result["members"] = new JArray(crew.Values).DeepClone();
                result["recent"] = new JArray(events).DeepClone();
            }
            return result;
        }
    }
}
