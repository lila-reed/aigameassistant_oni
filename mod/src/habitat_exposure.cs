using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.CompilerServices;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class Habitat
    {
        private static readonly ConditionalWeakTable<GameClock, ExposureHistory> ExposureByGame =
            new ConditionalWeakTable<GameClock, ExposureHistory>();

        /// <summary>只采查询当时的值。脚下的格、体温和实际占地沿用同一轮原生温度读数。</summary>
        private static void AddExposure(JObject result, int selectedCell, int world, HashSet<int> cells,
            List<EntityRecord> entities)
        {
            GameClock clock = GameClock.Instance;
            // 温度格与可见动物由当前帧提供，世界库存的异步刷新不参与配对。
            if (clock == null) return;
            var adults = entities.Where(e => e.Kind == "critter" && (bool?)e.Json["hasBabyMonitor"] == false).ToArray();
            var history = ExposureByGame.GetValue(clock, _ => new ExposureHistory());
            if (adults.Length == 0 || adults.Length > 512)
            {
                history.Forget(selectedCell);
                return;
            }
            var frame = new ExposureFrame(clock.GetTimeAsDouble());
            foreach (int cell in cells)
                if (ValidTemperatureCell(cell, world) && Grid.Element[cell].id != SimHashes.Void)
                    frame.AddCell(cell, Grid.Element[cell].id.ToString(), Grid.Temperature[cell]);
            foreach (EntityRecord adult in adults)
            {
                int[] positions = null;
                if (adult.Json["temperatureContact"] is JObject contact)
                {
                    if ((bool?)contact["partial"] == false && (int?)contact["bodySubstitute"] == 0 &&
                        (int?)contact["solid"] == 0)
                        positions = ((JArray)contact["items"]).Select(p => Grid.XYToCell((int)p["x"], (int)p["y"])).ToArray();
                }
                else if (adult.Json["externalTemperatureK"] != null)
                    positions = new[] { adult.Cell };

                frame.AddAnimal(adult.InstanceId == int.MaxValue ? 0 : adult.InstanceId, adult.SessionObjectId,
                    adult.Species, adult.BodyTemperature ?? float.NaN,
                    (float?)adult.Json["externalTemperatureK"] ?? float.NaN, positions);
            }
            result["exposure"] = history.Observe(world, selectedCell, cells, frame);
        }
    }
}
