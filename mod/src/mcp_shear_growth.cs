using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>保留 WellFedShearable 的生长与掉落读数，不推断生长状态。</summary>
    internal static class ShearGrowth
    {
        internal static JObject FromMeal(float value, float maximum, float rawDeltaPerSecond, bool fullyGrown,
            string effectId, bool hasEffect, float? effectRemainingSeconds, string requiredFood,
            float caloriesPerCycle, float growthDurationCycles, string drop, float dropMassKg)
        {
            if (!Finite(value) || value < 0f || !FinitePositive(maximum) ||
                !FinitePositive(caloriesPerCycle) || !FinitePositive(growthDurationCycles) ||
                !FinitePositive(dropMassKg) || string.IsNullOrWhiteSpace(effectId) ||
                string.IsNullOrWhiteSpace(drop))
                return null;

            var result = new JObject
            {
                ["value"] = value,
                ["maximum"] = maximum,
                ["fullyGrown"] = fullyGrown,
                ["effectId"] = effectId,
                ["hasEffect"] = hasEffect,
                ["kcalPerCycle"] = caloriesPerCycle / 1000f,
                ["growthDurationCycles"] = growthDurationCycles,
                ["drop"] = drop,
                ["dropMassKg"] = dropMassKg
            };

            if (Finite(rawDeltaPerSecond)) result["rawDeltaPerSecond"] = rawDeltaPerSecond;
            if (!string.IsNullOrWhiteSpace(requiredFood)) result["requiredFood"] = requiredFood;
            if (hasEffect && effectRemainingSeconds.HasValue && Finite(effectRemainingSeconds.Value) &&
                effectRemainingSeconds.Value >= 0f)
                result["effectRemainingSeconds"] = effectRemainingSeconds.Value;

            return result;
        }

        private static bool FinitePositive(float value) => Finite(value) && value > 0f;

        private static bool Finite(float value) => !float.IsNaN(value) && !float.IsInfinity(value);
    }
}
