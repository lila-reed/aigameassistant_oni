using System;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>沙盒专用的即时建造与单体拆除入口；不修改游戏沙盒或调试开关。</summary>
    internal static class SandboxBuild
    {
        /// <summary>描述支持的沙盒动作及其严格参数。</summary>
        internal static void Describe(JObject actions)
        {
            actions["sandbox_build"] = "world,x,y,prefab[,materials,orientation]：按指定建材和朝向即时建造。省略时使用首选建材和 Neutral。朝向限该建筑 blueprint 返回的 permittedOrientations。按旋转后占地与原生位置规则检查，不检查科技、库存或建造菜单解锁。";
            actions["sandbox_connect"] = "world,x,y,layer,x2,y2,connected (boolean) 相邻的已建成管线格之间接通或断开。";
            actions["sandbox_remove"] = "world,x,y[,layer]：即时移除单个可拆建筑，不返还材料。";
        }

        /// <summary>执行沙盒即时建造或即时单体拆除；调用方负责验证暂停状态、活动世界和起点格。</summary>
        internal static JObject Execute(string action, JObject args, int cell)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            if (action == "sandbox_build") return Build(args, cell);
            if (action == "sandbox_connect") return Connect(args, cell);
            if (action == "sandbox_remove") return Remove(args, cell);
            throw new ArgumentException("Unknown sandbox build action");
        }

        /// <summary>校验占地后直接创建完成态建筑，不消耗库存且不要求科技解锁。</summary>
        private static JObject Build(JObject args, int cell)
        {
            Only(args, "world", "x", "y", "prefab", "materials", "orientation");
            string prefab = Text(args, "prefab");
            BuildingDef def = Assets.BuildingDefs.FirstOrDefault(b => b.PrefabID == prefab);
            if (def == null || !def.ShowInBuildMenu || def.Deprecated || !Game.IsCorrectDlcActiveForCurrentSave(def) || def.BuildingComplete == null)
                throw new ArgumentException("Unknown or unavailable building prefab");
            var facing = BuildOrientation.Parse(def, args["orientation"]);
            var pos = Grid.CellToPosCBC(cell, def.SceneLayer);
            GameObject preview = def.BuildingPreview == null ? null : GameUtil.KInstantiate(def.BuildingPreview, pos, Grid.SceneLayer.Ore);
            try
            {
                if (preview != null)
                {
                    BuildOrientation.SetPreview(preview, def, facing);
                    preview.SetActive(true);
                }
                string reason = "missing preview";
                if (!BuildingWorldCompatibility.IsCompatible(def, cell, out reason))
                    throw new InvalidOperationException("Building location rejected: " + reason);
                if (preview == null || !def.IsValidBuildLocation(preview, cell, facing, false, out reason) ||
                    !def.IsValidPlaceLocation(preview, cell, facing, false, out reason, true))
                    throw new InvalidOperationException("Building location rejected: " + reason);
                foreach (CellOffset offset in BuildOrientation.Rotate(def.PlacementOffsets, facing))
                {
                    if (!Grid.IsCellOffsetValid(cell, offset)) throw new ArgumentException("Building footprint is outside the map");
                    int occupied = Grid.OffsetCell(cell, offset);
                    if (!Grid.IsVisible(occupied) || Grid.WorldIdx[occupied] != Grid.WorldIdx[cell]) throw new ArgumentException("Building footprint crosses a world boundary");
                }
                var materials = SelectMaterials(args, def);
                Element primary = materials.Count == 0 ? null : ElementLoader.GetElement(materials[0]);
                if (primary == null) throw new ArgumentException("Primary material must be an element");
                float temp = Mathf.Min(def.Temperature, ElementLoader.GetMinMeltingPointAmongElements(materials) - 10f);
                GameObject placed = def.Build(cell, facing, null, materials, temp, playsound: true, timeBuilt: GameClock.Instance.GetTime());
                if (placed == null) throw new InvalidOperationException("Game rejected construction");
                return JObject.FromObject(new { prefab, cell, x = Grid.CellToXY(cell).x, y = Grid.CellToXY(cell).y, instant = true, orientation = facing.ToString(), materials = materials.Select(t => t.Name) });
            }
            finally { if (preview != null) Util.KDestroyGameObject(preview); }
        }

        /// <summary>检查每个材料类别的显式选择，或选取原生默认材料。</summary>
        private static System.Collections.Generic.List<Tag> SelectMaterials(JObject args, BuildingDef def)
        {
            var defaults = def.DefaultElements();
            if (args["materials"] == null) return defaults;
            var choices = args["materials"] as JArray;
            if (choices == null || choices.Count != def.MaterialCategory.Length || choices.Count == 0)
                throw new ArgumentException("materials must contain one material per category");
            var selected = new System.Collections.Generic.List<Tag>();
            for (int i = 0; i < choices.Count; i++)
            {
                if (choices[i].Type != JTokenType.String) throw new ArgumentException("Invalid material at index " + i);
                Tag tag = new Tag((string)choices[i]);
                if (!MaterialSelector.GetValidMaterials(new Tag(def.MaterialCategory[i])).Contains(tag))
                    throw new ArgumentException("Material is not valid for category " + i);
                selected.Add(tag);
            }
            return selected;
        }

        /// <summary>读取精确对象层名称，不接受数字、复合掩码或未定义枚举。</summary>
        private static ObjectLayer Layer(JObject args)
        {
            string name = Text(args, "layer");
            if (!Enum.TryParse(name, out ObjectLayer layer) || layer.ToString() != name ||
                (int)layer < 0 || layer >= ObjectLayer.NumLayers) throw new ArgumentException("Unknown layer");
            return layer;
        }

        /// <summary>允许原生工地和成品，排除预览对象。</summary>
        internal static bool Segment(KAnimGraphTileVisualizer visual) =>
            visual != null && visual.ConnectionManager != null &&
            (visual.GetComponent<BuildingComplete>() != null || visual.GetComponent<BuildingUnderConstruction>() != null);

        /// <summary>施工前确认指定方向均有同层端点，不自动加入其他相邻管网。</summary>
        internal static JObject[] Links(BuildingDef def, int cell, JObject args)
        {
            int mask = Int(args, "connections", 0, 15, 0);
            if (mask == 0) return Array.Empty<JObject>();
            if (def.BuildingUnderConstruction.GetComponent<KAnimGraphTileVisualizer>() == null ||
                def.PlacementOffsets.Length != 1)
                throw new ArgumentException("connections requires a single utility segment");
            var links = new System.Collections.Generic.List<JObject>();
            foreach (var side in new[]{ UtilityConnections.Left, UtilityConnections.Right, UtilityConnections.Up, UtilityConnections.Down })
            {
                if ((mask & (int)side) == 0) continue;
                int other = side == UtilityConnections.Left ? Grid.CellLeft(cell) : side == UtilityConnections.Right ?
                    Grid.CellRight(cell) : side == UtilityConnections.Up ? Grid.CellAbove(cell) : Grid.CellBelow(cell);
                if (!Grid.IsWorldValidCell(other) || !Grid.IsVisible(other) || Grid.WorldIdx[cell] != Grid.WorldIdx[other] ||
                    !Segment(Grid.Objects[other, (int)def.ObjectLayer]?.GetComponent<KAnimGraphTileVisualizer>()))
                    throw new ArgumentException("Missing connection endpoint: " + side);
                var xy = Grid.CellToXY(other);
                links.Add(new JObject { ["layer"] = def.ObjectLayer.ToString(), ["x2"] = xy.x, ["y2"] = xy.y, ["connected"] = true });
            }
            return links.ToArray();
        }

        /// <summary>成品上的实际连接不含未完工邻居。保留玩家已有的施工分支。</summary>
        internal static UtilityConnections PlannedMask(KAnimGraphTileVisualizer visual, int cell) =>
            visual.connectionManager == null ? visual.Connections :
                visual.Connections | visual.connectionManager.GetConnections(cell, false);

        /// <summary>只修改两端对应的连接位，不干涉交叉线路或其他相邻格。</summary>
        internal static JObject Connect(JObject args, int cell)
        {
            Only(args, "world", "x", "y", "x2", "y2", "layer", "connected");
            int x = Int(args, "x2", 0, Grid.WidthInCells - 1), y = Int(args, "y2", 0, Grid.HeightInCells - 1);
            var pos = Grid.CellToXY(cell);
            int dx = x - pos.x, dy = y - pos.y;
            int other = Grid.XYToCell(x,y);
            if (Math.Abs(dx) + Math.Abs(dy) != 1 || !Grid.IsWorldValidCell(other) || !Grid.IsVisible(other)
                || Grid.WorldIdx[other] != Grid.WorldIdx[cell] || args["connected"]?.Type != JTokenType.Boolean)
                throw new ArgumentException("Expected adjacent visible endpoints and boolean connected");
            var layer = Layer(args);
            var a = Grid.Objects[cell,(int)layer]?.GetComponent<KAnimGraphTileVisualizer>();
            var b = Grid.Objects[other,(int)layer]?.GetComponent<KAnimGraphTileVisualizer>();
            if (!Segment(a) || !Segment(b) || a == b || a.ConnectionManager != b.ConnectionManager)
                throw new InvalidOperationException("Expected two planned or completed segments of one utility type");
            var forward = dx > 0 ? UtilityConnections.Right : dx < 0 ? UtilityConnections.Left :
                dy > 0 ? UtilityConnections.Up : UtilityConnections.Down;
            var reverse = dx > 0 ? UtilityConnections.Left : dx < 0 ? UtilityConnections.Right :
                dy > 0 ? UtilityConnections.Down : UtilityConnections.Up;
            bool connected = (bool)args["connected"];
            if (connected && (!a.ConnectionManager.CanAddConnection(forward, cell, false, out var reason) ||
                !b.ConnectionManager.CanAddConnection(reverse, other, false, out reason)))
                throw new InvalidOperationException("Connection refused: " + reason);
            var from = PlannedMask(a, cell);
            var to = PlannedMask(b, other);
            a.UpdateConnections(connected ? from | forward : from & ~forward);
            b.UpdateConnections(connected ? to | reverse : to & ~reverse);
            a.Refresh();
            b.Refresh();
            return JObject.FromObject(new { cell, other, connected, from = (int)PlannedMask(a, cell), to = (int)PlannedMask(b, other) });
        }

        /// <summary>仅移除目标格中锚点建筑本身，避免 DeconstructTool 的全层批量行为。</summary>
        private static JObject Remove(JObject args, int cell)
        {
            Only(args, "world", "x", "y", "layer");
            GameObject go = args["layer"] != null ? Grid.Objects[cell, (int)Layer(args)] :
                Grid.Objects[cell, (int)ObjectLayer.Building] ?? Grid.Objects[cell, (int)ObjectLayer.FoundationTile];
            Building building = go == null ? null : go.GetComponent<Building>();
            Deconstructable deconstructable = go == null ? null : go.GetComponent<Deconstructable>();
            if (building == null || deconstructable == null || Grid.PosToCell(go.transform.GetPosition()) != cell)
                throw new InvalidOperationException("No removable building anchored at target cell");
            if (!deconstructable.allowDeconstruction) throw new InvalidOperationException("Building does not allow deconstruction");
            string prefab = building.Def.PrefabID;
            if (prefab == "Headquarters") throw new InvalidOperationException("Protected building");
            Util.KDestroyGameObject(go);
            return JObject.FromObject(new { prefab, cell, removed = true });
        }
    }
}
