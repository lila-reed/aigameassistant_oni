using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>Reads and adjusts the native battery-charge slider on supported generators.</summary>
    internal static class GeneratorSettings
    {
        private const int SLIDER_INDEX = 0;

        /// <summary>Read one visible completed ManualGenerator or coal Generator at a cell.</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y");
            return Snapshot(FindTarget(query, null));
        }

        /// <summary>Set the native generator slider in whole percent and return its actual readback.</summary>
        internal static JObject Set(JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "id", "percent");
            int id = McpInput.Int(args, "id", 1, int.MaxValue);
            DeviceTarget target = FindTarget(args, id);
            double requested = Percent(args);
            ISliderControl slider = Slider(target.GameObject, target.Kind);
            ValidateNativeSlider(slider);

            float before = GeneratorSliderPercent.NormalizeReadback(slider.GetSliderValue(SLIDER_INDEX));
            float value = (float)requested;
            if (before != value)
            {
                slider.SetSliderValue(value, SLIDER_INDEX);
                float afterWrite = slider.GetSliderValue(SLIDER_INDEX);
                if (!GeneratorSliderPercent.MatchesTarget(afterWrite, (int)requested))
                    throw new InvalidOperationException("Native generator slider did not retain the requested percentage");
            }

            JObject result = Snapshot(target);
            result["changed"] = before != value;
            result["previousPercent"] = before;
            return result;
        }

        private static DeviceTarget FindTarget(JObject args, int? expectedId)
        {
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            int activeWorld = ClusterManager.Instance.activeWorldId;
            if (world != activeWorld || !Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world)
                throw new ArgumentException("Expected a visible cell in the active world");

            var candidates = new List<DeviceTarget>();
            for (int index = 0; index < (int)ObjectLayer.NumLayers; index++)
            {
                GameObject go = Grid.Objects[cell, index];
                if (go == null || candidates.Any(candidate => candidate.GameObject == go)) continue;
                if (!go.activeInHierarchy || go.GetComponent<BuildingComplete>() == null ||
                    go.GetComponent<BuildingUnderConstruction>() != null || go.GetComponent<Building>() == null)
                    continue;

                KPrefabID prefab = go.GetComponent<KPrefabID>();
                if (prefab == null) continue;
                string kind = Kind(go, prefab.PrefabTag.Name);
                if (kind == null || (expectedId.HasValue && prefab.InstanceID != expectedId.Value)) continue;

                int anchor = Grid.PosToCell(go);
                if (!Grid.IsWorldValidCell(anchor) || Grid.WorldIdx[anchor] != world || !Grid.IsVisible(anchor))
                    continue;
                candidates.Add(new DeviceTarget(cell, (ObjectLayer)index, go, kind));
            }

            if (candidates.Count == 0)
                throw new ArgumentException(expectedId.HasValue
                    ? "Expected the specified completed generator id at a visible cell in the active world"
                    : "No supported completed generator at the visible target cell");
            if (candidates.Count > 1)
                throw new ArgumentException("Multiple generators found at target; query a cell occupied by only one generator");
            return candidates[0];
        }

        private static string Kind(GameObject go, string prefabId)
        {
            if (prefabId == "ManualGenerator" && go.GetComponent<ManualGenerator>() != null)
                return "manual_generator";

            if (prefabId == "Generator" && go.GetComponent<Generator>() is EnergyGenerator energy &&
                energy.formula.inputs != null && energy.formula.inputs.Length == 1 &&
                energy.formula.inputs[0].tag.Name == "Carbon" &&
                go.GetComponent<ManualDeliveryKG>()?.RequestedItemTag.Name == "Coal")
                return "coal_generator";

            return null;
        }

        private static ISliderControl Slider(GameObject go, string kind)
        {
            if (kind == "manual_generator") return go.GetComponent<ManualGenerator>();
            if (kind == "coal_generator") return go.GetComponent<EnergyGenerator>();
            throw new ArgumentException("Unsupported generator kind");
        }

        private static void ValidateNativeSlider(ISliderControl slider)
        {
            if (slider == null || slider.SliderDecimalPlaces(SLIDER_INDEX) != 0 ||
                slider.GetSliderMin(SLIDER_INDEX) != 0f || slider.GetSliderMax(SLIDER_INDEX) != 100f)
                throw new InvalidOperationException("Expected the native 0..100 whole-percent generator slider");
        }

        private static double Percent(JObject args)
        {
            JToken token = args["percent"];
            if (token == null || (token.Type != JTokenType.Integer && token.Type != JTokenType.Float) ||
                !double.TryParse(token.ToString(), NumberStyles.Float, CultureInfo.InvariantCulture, out double value) ||
                double.IsNaN(value) || double.IsInfinity(value) || value < 0d || value > 100d || value != Math.Truncate(value))
                throw new ArgumentException("percent must be a whole number from 0 through 100");
            return value;
        }

        private static JObject Snapshot(DeviceTarget target)
        {
            ISliderControl slider = Slider(target.GameObject, target.Kind);
            ValidateNativeSlider(slider);
            KPrefabID prefab = target.GameObject.GetComponent<KPrefabID>();
            Grid.CellToXY(target.Cell, out int x, out int y);
            var result = new JObject
            {
                ["kind"] = target.Kind,
                ["id"] = prefab.InstanceID,
                ["prefab"] = prefab.PrefabTag.Name,
                ["world"] = Grid.WorldIdx[target.Cell],
                ["x"] = x,
                ["y"] = y,
                ["layer"] = target.Layer.ToString(),
                ["setting"] = "batteryRefillPercent",
                ["percent"] = GeneratorSliderPercent.NormalizeReadback(slider.GetSliderValue(SLIDER_INDEX)),
                ["minPercent"] = slider.GetSliderMin(SLIDER_INDEX),
                ["maxPercent"] = slider.GetSliderMax(SLIDER_INDEX),
                ["decimalPlaces"] = slider.SliderDecimalPlaces(SLIDER_INDEX),
                ["units"] = "percent",
                ["nativeSliderIndex"] = SLIDER_INDEX,
                ["sliderMeaning"] = SliderMeaning(target.Kind)
            };

            if (target.Kind == "coal_generator")
            {
                EnergyGenerator generator = target.GameObject.GetComponent<EnergyGenerator>();
                result["fuelElementId"] = generator.formula.inputs[0].tag.Name;
                result["batteryThresholdControlsFuelDelivery"] = !generator.ignoreBatteryRefillPercent;
            }
            return result;
        }

        private static string SliderMeaning(string kind)
        {
            return kind == "manual_generator"
                ? "Start requesting work when the lowest battery drops below the threshold. A running duplicant may continue to full charge. Without batteries, work is requested for loads."
                : "Pause coal deliveries when all batteries have reached this percentage. Stored fuel can still burn. Use automation to control generation.";
        }

        private sealed class DeviceTarget
        {
            internal DeviceTarget(int cell, ObjectLayer layer, GameObject gameObject, string kind)
            {
                Cell = cell;
                Layer = layer;
                GameObject = gameObject;
                Kind = kind;
            }

            internal int Cell { get; }
            internal ObjectLayer Layer { get; }
            internal GameObject GameObject { get; }
            internal string Kind { get; }
        }
    }
}
