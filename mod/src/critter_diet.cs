using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    internal static partial class Habitat
    {
        /// <summary>只从本次已见样本中匹配一个活体，不在全局字典按编号寻找目标。</summary>
        private static JObject ReadDiet(JObject result, List<EntityRecord> entities, HashSet<int> cells,
            int world, int critterId, int offset, int limit)
        {
            var matches = entities.Where(v => v.Kind == "critter" && v.InstanceId == critterId).Take(2).ToArray();
            bool found = matches.Length == 1 && matches[0].Critter != null;
            result["found"] = found;
            var rows = new List<JObject>();
            if (!found)
            {
                result["note"] = "当前可见样本中没有唯一匹配的活体。先查 habitat，再核世界、房间和 id。";
                HabitatMath.FinishDietPage(result, rows, offset, limit);
                return result;
            }
            var record = matches[0];
            GameObject go = record.Critter;
            record.Json["sessionObjectId"] = record.SessionObjectId;
            result["critter"] = record.Json;
            var solid = go.GetSMI<SolidConsumerMonitor.Instance>();
            var fluid = go.GetSMI<GasAndLiquidConsumerMonitor.Instance>();
            var calories = go.GetSMI<CreatureCalorieMonitor.Instance>();
            // 固体消费者使用个体实际持有的 Diet，避免直接把预制件的完整列表当作现档食谱。
            void ReadSource(string source, Diet diet)
            {
                if (diet?.infos == null) return;
                foreach (Diet.Info d in diet.infos)
                {
                    if (d?.consumedTags == null) continue;
                    HabitatMath.AddDietRows(rows, source, d.foodType.ToString(),
                        d.consumedTags.Select(t => t.Name), d.caloriesPerKg,
                        d.producedElement == Tag.Invalid ? null : d.producedElement.Name,
                        d.producedConversionRate, d.produceSolidTile);
                }
            }
            ReadSource("solidConsumer", solid?.diet);
            ReadSource("fluidConsumer", fluid?.def?.diet);
            if (solid == null && fluid == null) ReadSource("calorieDefinition", calories?.def?.diet);
            result["hasSolidConsumer"] = solid != null;
            result["hasFluidConsumer"] = fluid != null;
            // 只有外露、未被收纳且与所选活体在同一可见样本的目标可以输出。目标不等于已进食。
            GameObject aim = solid?.targetEdible;
            if (ExposedAt(aim, -1, cells, world) && !aim.HasTag(GameTags.Entombed))
            {
                var pickup = aim.GetComponent<Pickupable>();
                var id = aim.GetComponent<KPrefabID>();
                int cell = Grid.PosToCell(aim);
                if (id != null && pickup != null && pickup.storage == null && !pickup.IsEntombed &&
                    BuriedMarkers.IsExposed(pickup, cell) && !new RailSnapshot().CellOf(pickup).HasValue)
                    result["exposedFoodTarget"] = new JObject
                    {
                        ["id"] = id.InstanceID, ["prefab"] = id.PrefabTag.Name, ["cell"] = cell,
                        ["x"] = Grid.CellToXY(cell).x, ["y"] = Grid.CellToXY(cell).y
                    };
            }
            result["note"] = "食物标签和换算来自原生 Diet。mode 是原生枚举，气液另看 source。啃活株、猎物等需核实际摄食。未见目标或记录不代表不能吃。";
            HabitatMath.FinishDietPage(result, rows, offset, limit);
            return result;
        }
    }
}
