using System;
using Newtonsoft.Json.Linq;
namespace Lila.OniMcp
{
    /// <summary>只用原生量纲做可离线验证的泉产率换算。</summary>
    internal static class GeyserDataMath
    {
        internal static double? ActiveAverageKgPerSecond(double averageKgPerSecond, double yearPercent)
        {
            if (!Finite(averageKgPerSecond) || !Finite(yearPercent) || yearPercent <= 0d || yearPercent > 1d) return null;
            return averageKgPerSecond / yearPercent;
        }

        internal static double? EruptionMassKg(double emitRateKgPerSecond, double eruptionSeconds)
        {
            if (!Finite(emitRateKgPerSecond) || !Finite(eruptionSeconds) || emitRateKgPerSecond < 0d || eruptionSeconds < 0d) return null;
            return emitRateKgPerSecond * eruptionSeconds;
        }

        internal static bool IsEruptionWindow(bool dormant, double remainingSeconds) =>
            !dormant && Finite(remainingSeconds) && remainingSeconds > 0d;

        /// <summary>记录实际喷出格，真空或零质量时不报无物理意义的温度。堵塞以发射器另报的状态为准。</summary>
        internal static JObject Outlet(string element, double massKg, double temperatureK, bool solid, bool foundation)
        {
            var result = new JObject { ["element"] = element, ["solid"] = solid, ["foundation"] = foundation };
            if (Finite(massKg) && massKg >= 0d)
            {
                result["massKg"] = massKg;
                if (massKg > 0d && element != "Vacuum" && Finite(temperatureK) && temperatureK > 0d)
                    result["temperatureK"] = temperatureK;
            }
            return result;
        }

        /// <summary>
        /// 只对固定喷发时序、按基础质量叠加且温升相加的已分析泉建表。
        /// 用活跃季基础质量独立重建当前一行，防止把已有调谐再次叠加。
        /// </summary>
        internal static JArray TuningLevels(JObject live, int limit, double baseActiveKgPerCycle, double baseK,
            double massFraction, double deltaK, double batchKg, double batchSeconds)
        {
            double Read(string key) => live.Value<double?>(key) ?? double.NaN;
            bool Positive(double n) => Finite(n) && n > 0d;
            bool Agrees(double a, double b) => Finite(a) && Finite(b) &&
                Math.Abs(a - b) <= Math.Max(Math.Abs(a), Math.Abs(b)) * 0.00002d;
            int current = live.Value<int?>("geotunerCount") ?? -1;
            double on = Read("eruptionSeconds"), interval = Read("intervalSeconds");
            double active = Read("activeSeconds"), year = Read("yearSeconds");
            if (limit < 1 || limit > 16 || current < 0 || current > limit ||
                !Positive(baseActiveKgPerCycle) || !Positive(baseK) ||
                !Positive(on) || !Positive(interval) || on > interval ||
                !Positive(active) || !Positive(year) || active > year ||
                !Positive(batchKg) || !Positive(batchSeconds) ||
                !Finite(massFraction) || massFraction < 0 || !Finite(deltaK) || deltaK < 0) return null;

            double duty = on / interval * (active / year);
            var result = new JArray();
            for (int count = 0; count <= limit; count++)
            {
                double activeRate = baseActiveKgPerCycle / 600d * (1d + count * massFraction);
                double rate = activeRate * interval / on;
                double mean = activeRate * (active / year);
                double kg = rate * on;
                double k = baseK + deltaK * count;
                double cost = count * batchKg * duty * 600d / batchSeconds;
                if (!Positive(rate) || !Positive(mean) || !Positive(kg) || !Positive(k) || !Finite(cost)) return null;
                if (count == current && (!Agrees(k, Read("outputK")) || !Agrees(rate, Read("kgPerSecond")) ||
                    !Agrees(mean, Read("averageKgPerSecond")) || !Agrees(kg, Read("eruptionMassKg")))) return null;
                result.Add(new JObject {
                    ["layers"] = count, ["outputK"] = k, ["kgPerSecond"] = rate,
                    ["activeAverageKgPerSecond"] = activeRate, ["averageKgPerSecond"] = mean,
                    ["eruptionMassKg"] = kg, ["materialKgPerCycle"] = cost
                });
            }
            return result;
        }

        internal static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
