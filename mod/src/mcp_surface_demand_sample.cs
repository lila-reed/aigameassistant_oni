using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>累计鱼类请求的氧气量，不将请求量解释为实际供给。</summary>
    internal sealed class SurfaceDemandSample
    {
        private readonly string meterId = Guid.NewGuid().ToString("N");
        private readonly double startGameSeconds;
        private double gameSeconds;
        private double? lastRequestGameSeconds;
        private double requestedKg;
        private double seconds;
        private long calls;
        private float? lastKgPerSecond;
        private float? lastDurationSeconds;
        private bool reliable = true;

        internal SurfaceDemandSample(double startGameSeconds)
        {
            if (!Finite(startGameSeconds) || startGameSeconds < 0d)
                throw new ArgumentOutOfRangeException(nameof(startGameSeconds));
            this.startGameSeconds = startGameSeconds;
            gameSeconds = startGameSeconds;
        }

        /// <summary>记录一次 ConsumeOxygen 请求，使用原生 float 乘积后累计。</summary>
        internal bool Record(double gameSeconds, float dt, float kgPerSecond, float durationSeconds)
        {
            if (!Finite(gameSeconds) || gameSeconds < startGameSeconds || gameSeconds < this.gameSeconds)
            {
                reliable = false;
                return false;
            }
            this.gameSeconds = gameSeconds;
            if (!reliable) return false;
            if (!FinitePositive(dt) || !FiniteNonNegative(kgPerSecond) || !FinitePositive(durationSeconds))
            {
                reliable = false;
                return false;
            }

            float requestKg = kgPerSecond * dt;
            if (!Finite(requestKg) || requestKg < 0f || calls == long.MaxValue)
            {
                reliable = false;
                return false;
            }

            double nextRequestedKg = requestedKg + requestKg;
            double nextSeconds = seconds + dt;
            if (!Finite(nextRequestedKg) || !Finite(nextSeconds))
            {
                reliable = false;
                return false;
            }

            requestedKg = nextRequestedKg;
            seconds = nextSeconds;
            calls++;
            lastRequestGameSeconds = gameSeconds;
            lastKgPerSecond = kgPerSecond;
            lastDurationSeconds = durationSeconds;
            return true;
        }

        /// <summary>返回独立请求累计快照。</summary>
        internal JObject Snapshot(double gameSeconds)
        {
            if (!Finite(gameSeconds) || gameSeconds < startGameSeconds || gameSeconds < this.gameSeconds)
                reliable = false;
            else
                this.gameSeconds = gameSeconds;

            var result = new JObject
            {
                ["meterId"] = meterId,
                ["startGameSeconds"] = startGameSeconds,
                ["gameSeconds"] = this.gameSeconds,
                ["reliable"] = reliable,
                ["calls"] = calls,
                ["requestedKg"] = requestedKg,
                ["seconds"] = seconds
            };
            if (lastRequestGameSeconds.HasValue) result["lastRequestGameSeconds"] = lastRequestGameSeconds.Value;
            if (lastKgPerSecond.HasValue) result["lastKgPerSecond"] = lastKgPerSecond.Value;
            if (lastDurationSeconds.HasValue) result["lastDurationSeconds"] = lastDurationSeconds.Value;
            return result;
        }

        private static bool FinitePositive(float value) => Finite(value) && value > 0f;

        private static bool FiniteNonNegative(float value) => Finite(value) && value >= 0f;

        private static bool Finite(float value) => !float.IsNaN(value) && !float.IsInfinity(value);

        private static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
