using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>计量属于本次读取后的观察期。吸入、内部转化和排入水管可有时间差。</summary>
    internal sealed class SteamSample
    {
        private readonly string id = Guid.NewGuid().ToString("N");
        private readonly double start;
        private long samples, callbacks, invalid;
        private double kg, kgK, workingSeconds, sampledSeconds;
        private double generatedJ;
        private long generationCallbacks;
        private bool generationPartial;
        private double? hottest;
        internal SteamSample(double startSeconds) { start = startSeconds; }
        private static bool Valid(float value) => value > 0 && !float.IsInfinity(value);

        internal void Consume(float massKg, float temperatureK)
        {
            if (massKg == 0f) return;
            if (!Valid(massKg) || !Valid(temperatureK)) { invalid++; return; }
            callbacks++;
            kg += massKg;
            kgK += (double)massKg * temperatureK;
        }

        internal void Tick(float seconds, bool generating, float? bodyK)
        {
            if (!Valid(seconds)) { invalid++; return; }
            samples++;
            sampledSeconds += seconds;
            if (generating) workingSeconds += seconds;
            if (bodyK.HasValue && Valid(bodyK.Value))
                hottest = Math.Max(hottest ?? bodyK.Value, bodyK.Value);
        }

        /// <summary>只累计完整可见时传给原生发电入口的正焦耳，缓冲溢出另计。</summary>
        internal void Generate(float joules, bool fullyVisible)
        {
            if (!fullyVisible || float.IsNaN(joules) || float.IsInfinity(joules) || joules < 0)
            {
                generationPartial = true;
                return;
            }
            if (joules == 0) return;
            generatedJ += joules;
            generationCallbacks++;
        }

        internal static JToken Watts(float value) => !float.IsNaN(value) && !float.IsInfinity(value) && value >= 0
            ? new JValue(value) : JValue.CreateNull();

        internal JObject Snapshot(double now, bool generationAvailable = false) => JObject.FromObject(new {
            meterId = id, startGameSeconds = start, gameSeconds = now, samples, callbacks, invalid,
            sampledSeconds, generatingSeconds = workingSeconds, maxBodyK = hottest,
            intakeKg = kg, intakeKgK = kgK, meanIntakeK = kg > 0 ? (double?)(kgK / kg) : null,
            generatedJ = generationAvailable && !generationPartial ? (double?)generatedJ : null,
            generationCallbacks = generationAvailable ? (long?)generationCallbacks : null,
            generationPartial = generationAvailable ? (bool?)generationPartial : null
        });
    }

    /// <summary>复核原生 CanSteamFlow 的两个独立极值。不得借此查询未揭示的入口。</summary>
    internal static class SteamIntake
    {
        internal static JObject Read(int[] cells, int width, float requiredMass, float minK, float? bodyK, float maxK,
            Func<int, bool> visible, Func<int, bool> steam, Func<int, float> mass, Func<int, float> temperature)
        {
            var items = new JArray();
            float maximumKg = 0, maximumK = 0;
            int sources = 0;
            var seen = new HashSet<int>();
            bool partial = cells == null || cells.Length == 0;
            foreach (int c in cells ?? Array.Empty<int>())
            {
                if (c < 0 || !seen.Add(c) || !visible(c)) { partial = true; continue; }
                bool source = steam(c);
                var row = new JObject { ["x"] = c % width, ["y"] = c / width, ["source"] = source };
                if (source)
                {
                    float kg = mass(c), k = temperature(c);
                    if (!HabitatMath.Finite(kg) || !HabitatMath.Finite(k)) { partial = true; continue; }
                    row["massKg"] = kg;
                    row["temperatureK"] = k;
                    maximumKg = Math.Max(maximumKg, kg);
                    maximumK = Math.Max(maximumK, k);
                    sources++;
                }
                items.Add(row);
            }
            return new JObject
            {
                ["partial"] = partial, ["inlets"] = items,
                ["requiredMassKg"] = requiredMass, ["minActiveTemperatureK"] = minK,
                ["maxBuildingTemperatureK"] = maxK,
                ["buildingTooHot"] = bodyK.HasValue ? new JValue(bodyK.Value > maxK) : JValue.CreateNull(),
                ["maxSourceMassKg"] = partial ? JValue.CreateNull() : new JValue(maximumKg),
                ["maxSourceTemperatureK"] = partial || sources == 0 ? JValue.CreateNull() : new JValue(maximumK),
                ["insufficientMass"] = partial ? JValue.CreateNull() : new JValue(maximumKg < requiredMass),
                ["insufficientTemperature"] = partial ? JValue.CreateNull() : new JValue(maximumK < minK)
            };
        }
    }
}
