using System.Collections.Generic;
using Klei.AI;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    internal static partial class Habitat
    {
        // GetBubblesInCell 会扫描泡体。只在有相应生物的小房间首页统计，分开报网格与在途泡体。
        private static void AddOxygenPool(JObject result, HashSet<int> cells, List<EntityRecord> entities)
        {
            if (cells.Count > 128 || !entities.Exists(e => e.Json["flueCoral"] != null || e.Json["surfaceAir"] != null)) return;
            var bubbles = BubbleManager.instance;
            var inCell = new List<BubbleManager.CellBubbleInfo>();
            double gas = 0, rising = 0, liquid = 0;
            int gasCells = 0, liquidCells = 0, bubbleCells = 0;
            float peakKg = 0;
            foreach (int cell in cells)
            {
                if (Grid.Element[cell].id == SimHashes.Oxygen && Grid.Mass[cell] > 0f)
                {
                    gasCells++;
                    gas += Grid.Mass[cell];
                    peakKg = Mathf.Max(peakKg, Grid.Mass[cell]);
                }
                else if (Grid.Element[cell].IsLiquid && Grid.Mass[cell] > 0f)
                {
                    liquidCells++;
                    liquid += Grid.Mass[cell];
                }
                if (bubbles == null) continue;
                bubbles.GetBubblesInCell(cell, inCell);
                foreach (var bubble in inCell)
                {
                    if (bubble.element != SimHashes.Oxygen || bubble.totalMass <= 0f) continue;
                    rising += bubble.totalMass;
                    bubbleCells++;
                }
            }
            var pool = new JObject
            {
                ["oxygenCells"] = gasCells, ["gridOxygenKg"] = gas, ["peakOxygenKg"] = peakKg,
                ["liquidCells"] = liquidCells, ["allLiquidsKg"] = liquid
            };
            if (bubbles != null)
            {
                pool["bubbleCells"] = bubbleCells;
                pool["bubbleOxygenKg"] = rising;
            }
            result["oxygenPool"] = pool;
        }

        private static void AddFlueCoral(GameObject go, int world, JObject row)
        {
            var coral = go.GetSMI<OxyCoral.Instance>();
            if (coral?.def?.OutputBubbleCells == null) return;
            var outlets = new JArray();
            bool wild = coral.IsWild;
            var info = new JObject
            {
                ["isWild"] = wild, ["isWilted"] = coral.IsWilted, ["minLux"] = coral.def.MinLuxRequired,
                ["configuredKgPerSecond"] = coral.def.OxygenProductionRate * (wild ? 0.25f : 1f),
                ["outlets"] = outlets
            };
            row["flueCoral"] = info;
            int origin = Grid.PosToCell(coral);
            foreach (CellOffset offset in coral.def.OutputBubbleCells)
            {
                int cell = Grid.OffsetCell(origin, offset);
                if (!Visible(cell, world)) continue;
                var item = new JObject
                {
                    ["x"] = Grid.CellToXY(cell).x, ["y"] = Grid.CellToXY(cell).y,
                    ["lightLux"] = Grid.LightIntensity[cell], ["element"] = Grid.Element[cell].id.ToString(),
                    ["massKg"] = Grid.Mass[cell], ["solid"] = Grid.Solid[cell]
                };
                if (ValidTemperatureCell(cell, world)) item["temperatureK"] = Grid.Temperature[cell];
                outlets.Add(item);
            }
            // 判光时取最大值，实际生成气泡时随机选格。不可用最亮格替代各出口。
            bool partial = outlets.Count != coral.def.OutputBubbleCells.Length || outlets.Count == 0;
            info["partial"] = partial;
            if (!partial)
            {
                info["lit"] = coral.IsThereEnoughLight();
                var meter = CoralMeter.Read(coral);
                if (meter != null) info["bubbleMeter"] = meter;
            }
            if (!wild && go.GetComponent<ReceptacleMonitor>()?.smi?.ReceptacleObject?.GetComponent<Storage>() != null)
            {
                info["availableLimeCapacityKg"] = coral.GetAvailablePoopCapacity();
                var irrigation = go.GetSMI<IrrigationMonitor.Instance>();
                if (irrigation != null) info["irrigationAvailableKg"] = irrigation.total_fertilizer_available;
                var fertilizer = go.GetSMI<FertilizationMonitor.Instance>();
                if (fertilizer != null) info["fertilizerAvailableKg"] = fertilizer.total_fertilizer_available;
            }
        }

        private static void AddSurfaceAir(GameObject go, Effects effects, int cell, int world, JObject row)
        {
            var fish = go.GetSMI<SurfaceAirConsumerMonitor.Instance>();
            if (fish?.def == null) return;
            var info = new JObject
            {
                ["element"] = fish.def.element.ToString(), ["minimumKg"] = fish.def.minimumMassThreshold,
                ["cooldownSeconds"] = fish.def.cooldown
            };
            row["surfaceAir"] = info;
            if (effects != null) info["hasEffect"] = effects.HasEffect(ParrotFishTuning.SURFACE_AIR_CONSUMED_EFFECT_ID);
            if (Visible(cell, world) && Visible(Grid.CellAbove(cell), world) && Visible(Grid.CellBelow(cell), world))
                info["atSuitableSurface"] = fish.IsSurfaceLiquidCell(cell);
            var meter = CoralMeter.Read(fish);
            if (meter != null) info["requestMeter"] = meter;
        }
    }
}
