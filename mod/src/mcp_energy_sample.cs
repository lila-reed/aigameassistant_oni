using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>累计设备收到的有效能量，不把需求量解释为已供给功率。</summary>
    internal sealed class EnergySample
    {
        private readonly string meterId = Guid.NewGuid().ToString("N");
        private readonly double startGameSeconds;
        private double gameSeconds;
        private double generatorJ;
        private double batteryJ;
        private double deliveredJ;
        private long positiveTransfers;
        private bool reliable = true;

        internal EnergySample(double startGameSeconds)
        {
            if (!Finite(startGameSeconds) || startGameSeconds < 0d)
                throw new ArgumentOutOfRangeException(nameof(startGameSeconds));
            this.startGameSeconds = startGameSeconds;
            gameSeconds = startGameSeconds;
        }

        /// <summary>记录一次原生分配结果。非法输入不会改变有效累计值。</summary>
        internal bool Record(double neededBeforeJ, double remainingJ, bool fromBattery)
        {
            if (!Finite(neededBeforeJ) || !Finite(remainingJ) ||
                neededBeforeJ < 0d || remainingJ < 0d || remainingJ > neededBeforeJ)
            {
                reliable = false;
                return false;
            }

            double delivered = neededBeforeJ - remainingJ;
            if (delivered == 0d) return true;
            if (positiveTransfers == long.MaxValue)
            {
                reliable = false;
                return false;
            }

            double nextDelivered = deliveredJ + delivered;
            double nextSource = (fromBattery ? batteryJ : generatorJ) + delivered;
            if (!Finite(nextDelivered) || !Finite(nextSource))
            {
                reliable = false;
                return false;
            }

            deliveredJ = nextDelivered;
            if (fromBattery) batteryJ = nextSource;
            else generatorJ = nextSource;
            positiveTransfers++;
            return true;
        }

        /// <summary>返回副本快照。无效或回拨时间标记样本不可靠并保留最近的有效时间。</summary>
        internal JObject Snapshot(double gameSeconds)
        {
            if (!Finite(gameSeconds) || gameSeconds < startGameSeconds || gameSeconds < this.gameSeconds)
                reliable = false;
            else
                this.gameSeconds = gameSeconds;

            return new JObject
            {
                ["meterId"] = meterId,
                ["startGameSeconds"] = startGameSeconds,
                ["gameSeconds"] = this.gameSeconds,
                ["generatorJ"] = generatorJ,
                ["batteryJ"] = batteryJ,
                ["deliveredJ"] = deliveredJ,
                ["positiveTransfers"] = positiveTransfers,
                ["reliable"] = reliable
            };
        }

        private static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
