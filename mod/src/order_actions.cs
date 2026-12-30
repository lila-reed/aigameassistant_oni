using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>通过游戏原生工具执行经过校验的玩家指令。须在游戏主线程调用。</summary>
    internal static class OrderActions
    {

        /// <summary>执行指令并返回动作结果。</summary>
        public static JObject Execute(string action, JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            if (action == "auto_harvest")
            {
                McpInput.Only(args, "x", "y", "world", "enabled");
                if (args["enabled"]?.Type != JTokenType.Boolean) throw new ArgumentException("Expected enabled boolean");
                int location = Cell(args);
                for (int i = 0; i < Grid.ObjectLayers.Length; i++)
                {
                    var plant = Grid.Objects[location, i];
                    var target = plant == null ? null : plant.GetComponent<HarvestDesignatable>();
                    if (target == null || !target.showUserMenuButtons) continue;
                    target.SetHarvestWhenReady((bool)args["enabled"]);
                    return new JObject { ["enabled"] = target.HarvestWhenReady, ["cell"] = location };
                }
                throw new InvalidOperationException("No eligible plant");
            }
            if (action == "cancel_build")
            {
                McpInput.Only(args, "x", "y", "world", "layer");
                int location = Cell(args);
                string key = McpInput.Text(args, "layer");
                if (!Enum.TryParse(key, out ObjectLayer layerId) || layerId.ToString() != key || (int)layerId < 0 || layerId >= ObjectLayer.NumLayers)
                    throw new ArgumentException("Invalid layer");
                var site = Grid.Objects[location, (int)layerId];
                if (site == null || site.GetComponent<BuildingUnderConstruction>() == null || site.GetComponent<Constructable>() == null)
                    throw new InvalidOperationException("No construction order");
                site.Trigger((int)GameHashes.Cancel);
                return Result(action, location);
            }
            if (action == "move_duplicant") return Move(args);
            if (action == "priority") return SetPriority(args);
            if (action == "sweep" || action == "cancel_sweep") return Sweep(args, action == "sweep");
            if (action == "harvest") return Harvest(args);
            McpInput.Only(args, "x", "y", "world");
            int cell = Cell(args);
            switch (action)
            {
                case "dig":
                    if (DigTool.Instance == null) throw new InvalidOperationException("Dig tool is unavailable");
                    if (!Grid.Solid[cell] || Grid.Foundation[cell] || Grid.Element[cell].id == SimHashes.Unobtanium || Grid.Objects[cell, (int)ObjectLayer.DigPlacer] != null) throw new InvalidOperationException("Cell is not diggable");
                    var placer = DigTool.PlaceDig(cell);
                    if (placer == null) throw new InvalidOperationException("Game rejected the dig order");
                    return Result(action, cell);
                case "cancel_dig":
                    var dig = Grid.Objects[cell, (int)ObjectLayer.DigPlacer];
                    if (dig == null || dig.GetComponent<Diggable>() == null) throw new InvalidOperationException("No dig order at cell");
                    dig.Trigger((int)GameHashes.Cancel);
                    return Result(action, cell);
                case "deconstruct":
                    if (DeconstructTool.Instance == null) throw new InvalidOperationException("Deconstruct tool is unavailable");
                    DeconstructTool.Instance.DeconstructCell(cell);
                    if (!AnyDeconstruct(cell, true)) throw new InvalidOperationException("Game did not mark an object for deconstruction");
                    return Result(action, cell);
                case "cancel_deconstruct":
                    int cancelled = 0;
                    for (int layer = 0; layer < Grid.ObjectLayers.Length; layer++)
                    {
                        var go = Grid.Objects[cell, layer];
                        var component = go == null ? null : go.GetComponent<Deconstructable>();
                        if (component != null && component.IsMarkedForDeconstruction())
                        { component.CancelDeconstruction(); if (!component.IsMarkedForDeconstruction()) cancelled++; }
                    }
                    if (cancelled == 0) throw new InvalidOperationException("No deconstruction order at cell");
                    var result = Result(action, cell); result["affected"] = cancelled; return result;
                default: throw new ArgumentException("Unknown order action: " + action, nameof(action));
            }
        }

        /// <summary>只通过角色导航监视器请求移动。</summary>
        private static JObject Move(JObject args)
        {
            McpInput.Only(args, "x", "y", "world", "duplicantId");
            int cell = Cell(args);
            int id = McpInput.Int(args, "duplicantId", 1, int.MaxValue);
            MinionIdentity identity = null;
            foreach (var candidate in Components.LiveMinionIdentities)
                if (candidate != null && candidate.GetComponent<KPrefabID>() != null && candidate.GetComponent<KPrefabID>().InstanceID == id) { identity = candidate; break; }
            if (identity == null) throw new InvalidOperationException("Duplicant not found");
            var navigator = identity.GetComponent<Navigator>();
            var monitor = navigator == null ? null : navigator.GetSMI<MoveToLocationMonitor.Instance>();
            if (navigator == null || monitor == null) throw new InvalidOperationException("Duplicant has no move monitor");
            if (!navigator.CanReach(cell)) throw new InvalidOperationException("Cell is unreachable");
            monitor.MoveToLocation(cell);
            return Result("move_duplicant", cell);
        }

        /// <summary>调整目标格可分配的任务优先级。</summary>
        private static JObject SetPriority(JObject args)
        {
            McpInput.Only(args, "x", "y", "world", "priority"); int cell = Cell(args);
            int value = McpInput.Int(args, "priority", 1, 9);
            int changed = 0, unchanged = 0;
            var seen = new HashSet<Prioritizable>();
            var after = new PrioritySetting(PriorityScreen.PriorityClass.basic, value);
            for (int layer = 0; layer < Grid.ObjectLayers.Length; layer++)
            {
                var go = Grid.Objects[cell, layer]; var p = go == null ? null : go.GetComponent<Prioritizable>();
                if (p == null || !p.showIcon || !p.IsPrioritizable() || !seen.Add(p)) continue;
                if (p.GetMasterPriority() == after) { unchanged++; continue; }
                p.SetMasterPriority(after);
                if (p.GetMasterPriority() != after) throw new InvalidOperationException("Native priority change failed; recheck all layers");
                changed++;
            }
            if (seen.Count == 0) throw new InvalidOperationException("No prioritizable object at cell");
            var result = Result("priority", cell);
            result["priority"] = value;
            result["affected"] = changed;
            result["alreadySet"] = unchanged;
            return result;
        }

        /// <summary>对有清扫组件的物件调整标记。</summary>
        private static JObject Sweep(JObject args, bool mark)
        {
            McpInput.Only(args, "x", "y", "world", "pickupId");
            int cell = Cell(args);
            int? pickupId = args["pickupId"] == null ? (int?)null : McpInput.Int(args, "pickupId", 1, int.MaxValue);
            var targets = new List<Clearable>();
            var seen = new HashSet<int>();

            if (pickupId.HasValue)
            {
                var pickup = Survey.FindGroundStack(cell, pickupId.Value);
                var clearable = pickup.GetComponent<Clearable>();
                if (clearable == null)
                    throw new InvalidOperationException("Ground pickup is not natively clearable");
                targets.Add(clearable);
            }
            else
            {
                // ObjectLayers exposes only a head for the pickup layer. Walk the native ground stack for every exposed loose item.
                foreach (var pickup in Survey.GroundStacks(cell, new RailSnapshot()))
                {
                    var clearable = pickup == null ? null : pickup.GetComponent<Clearable>();
                    if (clearable != null && seen.Add(pickup.GetInstanceID())) targets.Add(clearable);
                }

                // Preserve the existing action for non-pickup clearables at the cell.
                for (int layer = 0; layer < Grid.ObjectLayers.Length; layer++)
                {
                    var go = Grid.Objects[cell, layer];
                    var clearable = go == null ? null : go.GetComponent<Clearable>();
                    if (go == null || go.GetComponent<Pickupable>() != null || clearable == null) continue;
                    if (seen.Add(go.GetInstanceID())) targets.Add(clearable);
                }
            }

            if (targets.Count == 0) throw new InvalidOperationException("No native clearable target at cell");
            int changed = 0, alreadySet = 0;
            foreach (var clearable in targets)
            {
                var prefabId = clearable.GetComponent<KPrefabID>();
                bool before = prefabId != null && prefabId.HasTag(GameTags.Garbage);
                if (before == mark) { alreadySet++; continue; }
                if (mark) clearable.MarkForClear(); else clearable.CancelClearing();
                bool after = prefabId != null && prefabId.HasTag(GameTags.Garbage);
                if (after != before && after == mark) changed++;
                else throw new InvalidOperationException("Native sweep order did not reach the requested state");
            }
            var result = Result(mark ? "sweep" : "cancel_sweep", cell);
            result["affected"] = changed;
            result["alreadySet"] = alreadySet;
            if (pickupId.HasValue) result["pickupId"] = pickupId.Value;
            return result;
        }

        /// <summary>收获已成熟的作物。</summary>
        private static JObject Harvest(JObject args)
        {
            McpInput.Only(args, "x", "y", "world"); int cell = Cell(args);
            bool plantFound = false;
            for (int layer = 0; layer < Grid.ObjectLayers.Length; layer++)
            {
                var go = Grid.Objects[cell, layer]; var h = go == null ? null : go.GetComponent<Harvestable>();
                var designation = go == null ? null : go.GetComponent<HarvestDesignatable>();
                if (h != null && designation != null) plantFound = true;
                if (h == null || designation == null || !h.CanBeHarvested) continue;
                bool before = designation.MarkedForHarvest; designation.MarkForHarvest();
                if (!designation.MarkedForHarvest && !before) throw new InvalidOperationException("Game did not mark harvest order");
                var result = Result("harvest", cell); result["marked"] = designation.MarkedForHarvest; return result;
            }
            throw new InvalidOperationException(plantFound
                ? "Plant is not ready to harvest. Check plants.canHarvest, grown and growthPercent."
                : "No harvestable plant at cell");
        }

        /// <summary>核实是否已有符合条件的拆除标记。</summary>
        private static bool AnyDeconstruct(int cell, bool marked)
        {
            for (int layer = 0; layer < Grid.ObjectLayers.Length; layer++)
            { var go = Grid.Objects[cell, layer]; var d = go == null ? null : go.GetComponent<Deconstructable>(); if (d != null && d.IsMarkedForDeconstruction() == marked) return true; }
            return false;
        }

        /// <summary>检查坐标、世界归属与可见性。</summary>
        private static int Cell(JObject args)
        {
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int world = McpInput.Int(args, "world", 0, 255);
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != world) throw new ArgumentException("Coordinates do not belong to the specified world");
            if (!Grid.IsVisible(cell)) throw new InvalidOperationException("Cell is not visible");
            return cell;
        }

        /// <summary>返回指令目标，任务完成情况需再次查询。</summary>
        private static JObject Result(string action, int cell) => new JObject { ["action"] = action, ["cell"] = cell, ["x"] = Grid.CellToXY(cell).x, ["y"] = Grid.CellToXY(cell).y, ["world"] = (int)Grid.WorldIdx[cell] };

        /// <summary>返回动作参数说明。</summary>
        public static JObject Describe() => JObject.FromObject(new {
            dig = "x,y,world：可见的可挖实心格。",
            cancel_dig = "x,y,world：取消该格已有挖掘标记。",
            deconstruct = "x,y,world：对该格应用游戏原生拆除工具。",
            cancel_deconstruct = "x,y,world：取消该格所有已标记拆除对象。",
            move_duplicant = "x,y,world,duplicantId：将复制人移动目标设为可达格；duplicantId 与 EntityData.id 对齐。",
            priority = "x,y,world,priority(1..9)：设置该格可优先对象的基础优先级。",
            sweep = "x,y,world[,pickupId]：标记该格可清扫物品。指定 pickupId 时只处理该格对应的地面散件，省略时处理全部可见可清扫地面散件和其他 Clearable 对象。",
            cancel_sweep = "x,y,world[,pickupId]：取消该格清扫标记。指定 pickupId 时只处理该格对应的地面散件，省略时处理全部可见可清扫地面散件和其他 Clearable 对象。",
            harvest = "x,y,world：对可收获植物设置原生收获标记。"
        });
    }
}
