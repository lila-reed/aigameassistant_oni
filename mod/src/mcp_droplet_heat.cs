using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>对同格同元素的真实在途颗粒求加权温度。与原生质量总和不符时保留原读数。</summary>
    internal sealed class DropletHeat
    {
        private int count;
        private bool invalid;
        private float nativeSum, min, max;
        private double mass, kgK;

        internal void Include(float massKg, float temperatureK)
        {
            if (!(massKg > 0f) || !(temperatureK > 0f) || float.IsInfinity(massKg) || float.IsInfinity(temperatureK))
            {
                invalid = true;
                return;
            }
            if (count == 0 || temperatureK < min) min = temperatureK;
            if (count == 0 || temperatureK > max) max = temperatureK;
            // FallingWater.GetInfo 按颗粒顺序以 float 累加。加权温度独立使用 double。
            nativeSum += massKg;
            mass += massKg;
            kgK += (double)massKg * temperatureK;
            count++;
        }

        internal void Attach(JObject row)
        {
            if (invalid || count == 0 || float.IsInfinity(nativeSum) || (string)row?["kind"] != "falling") return;
            var kg = row["massKg"];
            if (kg == null || (kg.Type != JTokenType.Float && kg.Type != JTokenType.Integer) ||
                (float)kg != nativeSum) return;
            row["temperatureK"] = kgK / mass;
            row["minK"] = min;
            row["maxK"] = max;
            row["dropletCount"] = count;
        }
    }
}
