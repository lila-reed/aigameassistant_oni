using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按调用顺序累计同一竖列和元素的落滴观测。</summary>
    internal sealed class DropletCounter
    {
        private long events;
        private long invalidEvents;
        private double massKg;
        private double massKgK;
        private double firstGameSeconds;
        private double lastGameSeconds;
        private int minY;
        private int maxY;
        private float minK;
        private float maxK;
        private bool hasSamples;
        private bool reliable = true;

        internal void Include(double seconds, int y, float kg, float temperatureK)
        {
            if (double.IsNaN(seconds) || double.IsInfinity(seconds) || seconds < 0d || y < 0 ||
                float.IsNaN(kg) || float.IsInfinity(kg) || kg <= 0f ||
                float.IsNaN(temperatureK) || float.IsInfinity(temperatureK) || temperatureK <= 0f ||
                (hasSamples && seconds < lastGameSeconds))
            {
                invalidEvents++;
                reliable = false;
                return;
            }

            if (!hasSamples)
            {
                firstGameSeconds = seconds;
                minY = y;
                maxY = y;
                minK = temperatureK;
                maxK = temperatureK;
                hasSamples = true;
            }
            else
            {
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                if (temperatureK < minK) minK = temperatureK;
                if (temperatureK > maxK) maxK = temperatureK;
            }

            events++;
            lastGameSeconds = seconds;
            massKg += (double)kg;
            massKgK += (double)kg * temperatureK;
        }

        internal JObject Result()
        {
            var result = new JObject
            {
                ["events"] = events,
                ["invalidEvents"] = invalidEvents,
                ["massKg"] = massKg,
                ["massKgK"] = massKgK,
                ["temperatureK"] = hasSamples ? (JToken)new JValue(massKgK / massKg) : JValue.CreateNull(),
                ["minK"] = hasSamples ? (JToken)new JValue(minK) : JValue.CreateNull(),
                ["maxK"] = hasSamples ? (JToken)new JValue(maxK) : JValue.CreateNull(),
                ["firstGameSeconds"] = hasSamples ? (JToken)new JValue(firstGameSeconds) : JValue.CreateNull(),
                ["lastGameSeconds"] = hasSamples ? (JToken)new JValue(lastGameSeconds) : JValue.CreateNull(),
                ["minY"] = hasSamples ? (JToken)new JValue(minY) : JValue.CreateNull(),
                ["maxY"] = hasSamples ? (JToken)new JValue(maxY) : JValue.CreateNull(),
                ["reliable"] = reliable
            };
            return result;
        }
    }
}
