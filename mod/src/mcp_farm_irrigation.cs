using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class Farm
    {
        // 只收已经按原生需求标签匹配的物质。管内存量、种子与其他肥料均不参与。
        internal static JObject IrrigationInput(string tag, float baseRate, float? factor,
            IEnumerable<(float kg, float kelvin)> matches)
        {
            double mass = 0, measured = 0, kgK = 0;
            foreach (var (kg, kelvin) in matches)
            {
                if (!(kg > 0f) || float.IsInfinity(kg)) continue;
                mass += kg;
                if (!(kelvin > 0f) || float.IsInfinity(kelvin)) continue;
                measured += kg;
                kgK += (double)kg * kelvin;
            }
            var row = new JObject { ["tag"] = tag, ["storedKg"] = mass, ["measuredKg"] = measured };
            if (measured > 0) row["massWeightedK"] = kgK / measured;
            if (baseRate >= 0f && !float.IsInfinity(baseRate)) row["baseKgPerSecond"] = baseRate;
            if (baseRate > 0f && !float.IsInfinity(baseRate) && factor > 0f && !float.IsInfinity(factor.Value))
            {
                double rate = (double)baseRate * factor.Value;
                row["consumptionKgPerSecond"] = rate;
                row["bufferSeconds"] = mass / rate;
            }
            return row;
        }
    }
}
