using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class Farm
    {
        private static bool AgeFinite(float? value)
        {
            return value.HasValue && !float.IsNaN(value.Value) && !float.IsInfinity(value.Value);
        }

        /// <summary>配置、成熟和老化读数分开，未知值不视作零。</summary>
        internal static JObject PlantAgeSnapshot(bool hasGrowing, bool? shouldGrowOld, float? maxAgeSeconds,
            bool? standardCropPlant, bool? ripe, float? progress)
        {
            bool validProgress = AgeFinite(progress) && progress.Value >= 0 && progress.Value <= 1;
            string status = !hasGrowing ? "missing"
                : shouldGrowOld == false ? "disabled"
                : !shouldGrowOld.HasValue || !standardCropPlant.HasValue || !ripe.HasValue ||
                  !AgeFinite(maxAgeSeconds) || maxAgeSeconds.Value <= 0 ? "unreadable"
                : !ripe.Value ? "not_ripe"
                : !validProgress ? "unreadable"
                : standardCropPlant.Value ? "standard" : "special";
            return new JObject {
                ["status"] = status,
                ["shouldGrowOld"] = shouldGrowOld.HasValue ? new JValue(shouldGrowOld.Value) : JValue.CreateNull(),
                ["maxAgeSeconds"] = AgeFinite(maxAgeSeconds) ? new JValue(maxAgeSeconds.Value) : JValue.CreateNull(),
                ["standardCropPlant"] = standardCropPlant.HasValue ? new JValue(standardCropPlant.Value) : JValue.CreateNull(),
                ["ripe"] = ripe.HasValue ? new JValue(ripe.Value) : JValue.CreateNull(),
                ["progress"] = (status == "standard" || status == "special") && validProgress
                    ? new JValue(progress.Value) : JValue.CreateNull()
            };
        }
    }
}
