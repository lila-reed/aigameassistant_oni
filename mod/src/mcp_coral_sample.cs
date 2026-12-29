using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>累计珊瑚原生已发出的气泡，不从查询推算产量。</summary>
    internal sealed class CoralSample
    {
        private const int MaximumOutlets = 12;

        private sealed class Outlet
        {
            internal long Bubbles;
            internal double EmittedKg;
        }

        private readonly string meterId = Guid.NewGuid().ToString("N");
        private readonly double startGameSeconds;
        private readonly Dictionary<(int X, int Y), Outlet> outlets =
            new Dictionary<(int X, int Y), Outlet>();
        private double gameSeconds;
        private double? lastEventGameSeconds;
        private long bubbles;
        private double emittedKg;
        private double temperatureMassKg;
        private double massTimesKelvin;
        private bool reliable = true;

        internal CoralSample(double startGameSeconds)
        {
            if (!Finite(startGameSeconds) || startGameSeconds < 0d)
                throw new ArgumentOutOfRangeException(nameof(startGameSeconds));
            this.startGameSeconds = startGameSeconds;
            gameSeconds = startGameSeconds;
        }

        /// <summary>记录一个已发出的气泡；无效事件使本表后续不再累计。</summary>
        internal bool Record(double gameSeconds, int x, int y, float kg, float? temperatureK)
        {
            if (!Finite(gameSeconds) || gameSeconds < startGameSeconds || gameSeconds < this.gameSeconds)
            {
                reliable = false;
                return false;
            }
            this.gameSeconds = gameSeconds;
            if (!reliable) return false;
            if (x < 0 || y < 0 || !FinitePositive(kg))
            {
                reliable = false;
                return false;
            }

            var key = (X: x, Y: y);
            outlets.TryGetValue(key, out Outlet current);
            if ((current == null && outlets.Count >= MaximumOutlets) || bubbles == long.MaxValue ||
                (current != null && current.Bubbles == long.MaxValue))
            {
                reliable = false;
                return false;
            }

            double nextOutletMass = kg + (current?.EmittedKg ?? 0d);
            double nextEmittedMass = emittedKg + kg;
            bool hasTemperature = temperatureK.HasValue && FinitePositive(temperatureK.Value);
            double nextTemperatureMass = temperatureMassKg;
            double nextMassTimesKelvin = massTimesKelvin;
            if (hasTemperature)
            {
                nextTemperatureMass += kg;
                nextMassTimesKelvin += (double)kg * temperatureK.Value;
            }
            if (!Finite(nextOutletMass) || !Finite(nextEmittedMass) ||
                !Finite(nextTemperatureMass) || !Finite(nextMassTimesKelvin))
            {
                reliable = false;
                return false;
            }

            if (current == null)
            {
                current = new Outlet();
                outlets.Add(key, current);
            }
            current.Bubbles++;
            current.EmittedKg = nextOutletMass;
            bubbles++;
            emittedKg = nextEmittedMass;
            temperatureMassKg = nextTemperatureMass;
            massTimesKelvin = nextMassTimesKelvin;
            lastEventGameSeconds = gameSeconds;
            return true;
        }

        /// <summary>返回独立快照，出口按坐标排序。</summary>
        internal JObject Snapshot(double gameSeconds)
        {
            if (!Finite(gameSeconds) || gameSeconds < startGameSeconds || gameSeconds < this.gameSeconds)
                reliable = false;
            else
                this.gameSeconds = gameSeconds;

            var entries = outlets
                .OrderBy(pair => pair.Key.X)
                .ThenBy(pair => pair.Key.Y)
                .Select(pair => new JObject
                {
                    ["x"] = pair.Key.X,
                    ["y"] = pair.Key.Y,
                    ["bubbles"] = pair.Value.Bubbles,
                    ["emittedKg"] = pair.Value.EmittedKg
                });
            var result = new JObject
            {
                ["meterId"] = meterId,
                ["startGameSeconds"] = startGameSeconds,
                ["gameSeconds"] = this.gameSeconds,
                ["reliable"] = reliable,
                ["bubbles"] = bubbles,
                ["emittedKg"] = emittedKg,
                ["temperatureMassKg"] = temperatureMassKg,
                ["massTimesKelvin"] = massTimesKelvin,
                ["outlets"] = new JArray(entries)
            };
            if (lastEventGameSeconds.HasValue) result["lastEventGameSeconds"] = lastEventGameSeconds.Value;
            if (temperatureMassKg > 0d) result["averageTemperatureK"] = massTimesKelvin / temperatureMassKg;
            return result;
        }

        private static bool FinitePositive(float value) => Finite(value) && value > 0f;

        private static bool Finite(float value) => !float.IsNaN(value) && !float.IsInfinity(value);

        private static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
