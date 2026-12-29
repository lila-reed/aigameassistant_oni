using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按当前游戏的实际调谐配置给出名义产率。仅读取，不指定设备或改动配置。</summary>
    internal static class GeyserTuning
    {
        private static JObject WithoutLevels(string reason) => new JObject { ["status"] = reason };

        private static bool FixedSchedule(Geyser.GeyserModification m) => !m.modifyElement &&
            m.iterationDurationModifier == 0 && m.iterationPercentageModifier == 0 &&
            m.yearDurationModifier == 0 && m.yearPercentageModifier == 0 && m.maxPressureModifier == 0;

        internal static JObject Read(Geyser geyser, JObject live)
        {
            var config = geyser.configuration;
            var map = GeoTunerConfig.geotunerGeyserSettings;
            if (map == null || !map.TryGetValue(config.typeId, out var spec) || string.IsNullOrEmpty(spec.material.Name))
                return WithoutLevels("noRule");
            var rule = spec.template;
            var now = config.GetModifier();
            int current = live.Value<int>("geotunerCount");
            if (Geyser.massModificationMethod != Geyser.ModificationMethod.Percentages ||
                Geyser.temperatureModificationMethod != Geyser.ModificationMethod.Values ||
                geyser.modifications?.Count != current || config.geyserType.element != config.GetElement() ||
                !FixedSchedule(rule) || !FixedSchedule(now) ||
                !(Math.Abs(now.massPerCycleModifier - current * rule.massPerCycleModifier) < 0.00001f) ||
                !(Math.Abs(now.temperatureModifier - current * rule.temperatureModifier) < 0.001f))
                return WithoutLevels("otherModifiers");

            int limit = GeoTunerConfig.MAX_GEOTUNED;
            var levels = GeyserDataMath.TuningLevels(live, limit, config.scaledRate, config.geyserType.temperature,
                rule.massPerCycleModifier, rule.temperatureModifier, spec.quantity, spec.duration);
            if (levels == null) return WithoutLevels("unverified");
            var result = new JObject {
                ["status"] = "projected", ["maxLayers"] = limit, ["material"] = spec.material.Name,
                ["batchKg"] = spec.quantity, ["batchSeconds"] = spec.duration,
                ["massFractionPerLayer"] = rule.massPerCycleModifier, ["temperaturePerLayerK"] = rule.temperatureModifier,
                ["levels"] = levels
            };
            // 元素相变点只用于标出需核对的层数，喷出格并不一定立即转相。
            var product = ElementLoader.FindElementByHash(config.GetElement());
            if (product != null && GeyserDataMath.Finite(product.highTemp) && product.highTemp > 0 &&
                product.highTempTransitionTarget != 0 && product.highTempTransitionTarget != SimHashes.Void &&
                product.highTempTransitionTarget != SimHashes.Vacuum &&
                product.highTempTransitionTarget != product.id)
            {
                result["highK"] = product.highTemp;
                result["highTarget"] = product.highTempTransitionTarget.ToString();
            }
            return result;
        }
    }
}
