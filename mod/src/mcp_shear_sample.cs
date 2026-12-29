using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>累计一次剪切站的原生产物回调，并保留最近事件。</summary>
    internal sealed class ShearSample
    {
        private const int MaximumGroups = 32;
        private const int RecentLimit = 8;

        private sealed class ProductTotal
        {
            internal long Completions;
            internal double MassKg;
        }

        private sealed class Event
        {
            internal double GameSeconds;
            internal int TargetSessionObjectId;
            internal string Species;
            internal string Drop;
            internal float MassKg;
            internal float? BodyK;
        }

        private readonly string meterId = Guid.NewGuid().ToString("N");
        private readonly double startGameSeconds;
        private readonly Dictionary<(string Species, string Drop), ProductTotal> byProduct =
            new Dictionary<(string Species, string Drop), ProductTotal>();
        private readonly Queue<Event> recent = new Queue<Event>();
        private double gameSeconds;
        private double massKg;
        private long completions;
        private bool reliable = true;
        private bool truncated;

        internal ShearSample(double startGameSeconds)
        {
            if (!Finite(startGameSeconds) || startGameSeconds < 0d)
                throw new ArgumentOutOfRangeException(nameof(startGameSeconds));
            this.startGameSeconds = startGameSeconds;
            gameSeconds = startGameSeconds;
        }

        /// <summary>记录一个剪切站产物回调。首次异常后不再累计事件。</summary>
        internal bool Record(double now, int targetSessionObjectId, string species, string drop,
            float massKg, float? bodyK)
        {
            if (!Finite(now) || now < startGameSeconds || now < gameSeconds)
            {
                reliable = false;
                return false;
            }
            gameSeconds = now;
            if (!reliable) return false;
            if (targetSessionObjectId == 0 || string.IsNullOrWhiteSpace(species) ||
                string.IsNullOrWhiteSpace(drop) || !FinitePositive(massKg))
            {
                reliable = false;
                return false;
            }

            var key = (Species: species, Drop: drop);
            byProduct.TryGetValue(key, out ProductTotal current);
            if ((current == null && byProduct.Count >= MaximumGroups) ||
                completions == long.MaxValue || (current != null && current.Completions == long.MaxValue))
            {
                reliable = false;
                return false;
            }

            double nextMass = massKg + (current?.MassKg ?? 0d);
            double nextTotalMass = this.massKg + massKg;
            if (!Finite(nextMass) || !Finite(nextTotalMass))
            {
                reliable = false;
                return false;
            }

            if (current == null)
            {
                current = new ProductTotal();
                byProduct.Add(key, current);
            }
            current.Completions++;
            current.MassKg = nextMass;
            this.massKg = nextTotalMass;
            completions++;

            float? validBody = bodyK.HasValue && FinitePositive(bodyK.Value) ? bodyK : null;
            recent.Enqueue(new Event
            {
                GameSeconds = now,
                TargetSessionObjectId = targetSessionObjectId,
                Species = species,
                Drop = drop,
                MassKg = massKg,
                BodyK = validBody
            });
            if (recent.Count > RecentLimit)
            {
                recent.Dequeue();
                truncated = true;
            }
            return true;
        }

        /// <summary>返回独立快照，产物按物种和掉落标识序数排序。</summary>
        internal JObject Snapshot(double now)
        {
            if (!Finite(now) || now < startGameSeconds || now < gameSeconds)
                reliable = false;
            else
                gameSeconds = now;

            var products = byProduct
                .OrderBy(pair => pair.Key.Species, StringComparer.Ordinal)
                .ThenBy(pair => pair.Key.Drop, StringComparer.Ordinal)
                .Select(pair => new JObject
                {
                    ["species"] = pair.Key.Species,
                    ["drop"] = pair.Key.Drop,
                    ["completions"] = pair.Value.Completions,
                    ["massKg"] = pair.Value.MassKg
                });
            var events = recent.Select(item =>
            {
                var record = new JObject
                {
                    ["gameSeconds"] = item.GameSeconds,
                    ["targetSessionObjectId"] = item.TargetSessionObjectId,
                    ["species"] = item.Species,
                    ["drop"] = item.Drop,
                    ["massKg"] = item.MassKg
                };
                if (item.BodyK.HasValue) record["bodyK"] = item.BodyK.Value;
                return record;
            });

            return new JObject
            {
                ["meterId"] = meterId,
                ["startGameSeconds"] = startGameSeconds,
                ["gameSeconds"] = gameSeconds,
                ["reliable"] = reliable,
                ["completions"] = completions,
                ["massKg"] = massKg,
                ["byProduct"] = new JArray(products),
                ["recent"] = new JArray(events),
                ["truncated"] = truncated
            };
        }

        private static bool FinitePositive(float value) => Finite(value) && value > 0f;

        private static bool Finite(float value) => !float.IsNaN(value) && !float.IsInfinity(value);

        private static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
