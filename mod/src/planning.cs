using System;
using System.Linq;
using System.Collections.Generic;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>复用建造、自定义菜单与研究队列的玩家操作。</summary>
    internal static class Planning
    {
        /// <summary>从活跃世界查找可见的目标格。</summary>
        private static int Target(JObject args)
        {
            int cell = Grid.XYToCell(Int(args, "x", 0, Grid.WidthInCells - 1), Int(args, "y", 0, Grid.HeightInCells - 1));
            int world = Int(args, "world", 0, 254);
            if (world != ClusterManager.Instance.activeWorldId || Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell))
                throw new ArgumentException("Expected visible cell in active world");
            return cell;
        }

        /// <summary>原生工地可单独设置施工特权，例如运输轨道。建筑定义的技能字段不是工单要求。</summary>
        private static JObject ConstructionSkill(BuildingDef def)
        {
            var constructable = def.BuildingUnderConstruction.GetComponent<Constructable>();
            if (constructable == null) return null;
            string perk = constructable.requiredSkillPerk;
            if (string.IsNullOrEmpty(perk)) return new JObject { ["required"] = false };
            var skills = Db.Get().Skills.resources.Where(s => s != null && !s.deprecated &&
                Game.IsCorrectDlcActiveForCurrentSave(s) && s.perks != null && s.perks.Any(p => p != null && p.Id == perk));
            return new JObject
            {
                ["required"] = true,
                ["perkId"] = perk,
                ["availableInWorld"] = MinionResume.AnyMinionHasPerk(perk, ClusterManager.Instance.activeWorldId),
                ["skillIds"] = new JArray(skills.Select(s => s.Id))
            };
        }

        /// <summary>读取当前建造蓝图与本世界材料；朝向可选，默认原生 Neutral。</summary>
        internal static JObject Blueprint(JObject args)
        {
            Only(args, "group", "prefab", "orientation");
            string prefab = Text(args, "prefab");
            var def = Assets.BuildingDefs.FirstOrDefault(b => b.PrefabID == prefab);
            if (def == null || def.Deprecated || !def.ShowInBuildMenu || !Game.IsCorrectDlcActiveForCurrentSave(def) ||
               def.BuildingPreview == null || def.BuildingUnderConstruction == null || def.BuildingComplete == null)
                throw new ArgumentException("Building not in current build menu");
            Orientation orientation = BuildOrientation.Parse(def, args["orientation"]);
            var valid = def.MaterialCategory.Select(category => MaterialSelector.GetValidMaterials(new Tag(category), true).ToList()).ToList();
            var logicOffsets = BuildOrientation.LogicPortOffsets(def, out bool logicPortsReliable);
            var wireLink = def.BuildingComplete.GetComponent<WireUtilityNetworkLink>();
            bool techComplete = Db.Get().TechItems.IsTechItemComplete(prefab);
            var result = JObject.FromObject(new
            {
                inventoryReady = SystemData.InventoryReady,
                world = ClusterManager.Instance.activeWorldId,
                prefab,
                orientation = orientation.ToString(),
                permittedOrientations = BuildOrientation.Permitted(def).Select(o => o.ToString()),
                rule = def.BuildLocationRule.ToString(),
                layer = def.ObjectLayer.ToString(),
                offsets = BuildOrientation.Offsets(def.PlacementOffsets, orientation),
                techComplete,
                ready = PlanScreen.Instance != null && PlanScreen.Instance.IsDefBuildable(def) && techComplete,
                constructionSkill = ConstructionSkill(def),
                consumeW = def.EnergyConsumptionWhenActive,
                requiredSkillPerkId = def.RequiredSkillPerkID,
                skillAvailableInWorld = string.IsNullOrEmpty(def.RequiredSkillPerkID) ||
                    MinionResume.AnyMinionHasPerk(def.RequiredSkillPerkID, ClusterManager.Instance.activeWorldId),
                produceW = def.GeneratorWattageRating,
                massKg = def.Mass,
                powerIn = BuildOrientation.Offset(def.PowerInputOffset, orientation),
                powerOut = BuildOrientation.Offset(def.PowerOutputOffset, orientation),
                utilityIn = BuildOrientation.Offset(def.UtilityInputOffset, orientation),
                utilityOut = BuildOrientation.Offset(def.UtilityOutputOffset, orientation),
                ports = BlueprintCapture.Ports(def, def.BuildingComplete, orientation),
                logicPortsReliable,
                logicInputPorts = BuildOrientation.Offsets(logicOffsets[0], orientation),
                logicOutputPorts = BuildOrientation.Offsets(logicOffsets[1], orientation),
                logicControlPorts = BuildOrientation.Offsets(logicOffsets[2], orientation),
                available = valid.Select(list => list.Select(t => SystemData.Resource(t.Name, true)).Where(r => (float)r["amount"] > 0)),
                choices = valid.Select(list => list.Select(t => t.Name))
            });
            if (wireLink != null)
            {
                CellOffset[] terminals = BuildOrientation.Rotate(new[] { wireLink.link1, wireLink.link2 }, orientation);
                result["wireBridge"] = WireBridgeBlueprint.Describe(def.BuildLocationRule.ToString(),
                    terminals[0].x, terminals[0].y, terminals[1].x, terminals[1].y);
            }
            return result;
        }

        /// <summary>查询合法建材，或按同一朝向通过原生位置与科技检查后下达施工计划。</summary>
        internal static JObject Plan(JObject args, bool place)
        {
            if (place) Only(args, "x", "y", "world", "prefab", "materials", "orientation", "connections");
            else Only(args, "group", "x", "y", "world", "prefab", "orientation");
            int cell = Target(args);
            string prefab = Text(args, "prefab");
            var def = Assets.BuildingDefs.FirstOrDefault(b => b.PrefabID == prefab);
            if (def == null || def.Deprecated || !def.ShowInBuildMenu || !Game.IsCorrectDlcActiveForCurrentSave(def) ||
                def.BuildingPreview == null || def.BuildingUnderConstruction == null)
                throw new ArgumentException("Building not in current build menu");
            Orientation orientation = BuildOrientation.Parse(def, args["orientation"]);
            var valid = def.MaterialCategory.Select(category => MaterialSelector.GetValidMaterials(new Tag(category), true).ToList()).ToList();
            bool ready = PlanScreen.Instance != null && PlanScreen.Instance.IsDefBuildable(def)
                && Db.Get().TechItems.IsTechItemComplete(prefab);
            // 原生逻辑端口用预览实例的位置而非 cell 参数计算。不得在共享预制体上刷新端口。
            var position = Grid.CellToPosCBC(cell, def.SceneLayer);
            var preview = GameUtil.KInstantiate(def.BuildingPreview, position, Grid.SceneLayer.Ore);
            try
            {
                BuildOrientation.SetPreview(preview, def, orientation);
                preview.SetActive(true);
                return CheckAndPlace(def, preview, cell, args, place, ready, valid, orientation);
            }
            finally { Util.KDestroyGameObject(preview); }
        }

        /// <summary>识别天然格上下的落地或悬挂设备。只报告风险，保留原生放置判定。</summary>
        internal static string SupportedBuilding(int cell)
        {
            if (!Grid.Solid[cell] || Grid.Foundation[cell]) return null;
            return SupportFor(cell, Grid.CellAbove(cell), BuildLocationRule.OnFloor)
                ?? SupportFor(cell, Grid.CellBelow(cell), BuildLocationRule.OnCeiling);
        }

        /// <summary>按实际占地对象区分外部支撑与同一工地尚未开挖的内部格。</summary>
        private static string SupportFor(int cell, int adjacent, BuildLocationRule rule)
        {
            if (!Grid.IsValidCell(adjacent) || !Grid.IsWorldValidCell(adjacent) || !Grid.IsVisible(adjacent)
                || Grid.WorldIdx[adjacent] != Grid.WorldIdx[cell]) return null;
            var owner = Grid.Objects[adjacent, (int)ObjectLayer.Building];
            // 未开挖的多格工地内部也可能是天然实心格。只有占地下面的地面才是外部支撑。
            if (owner == null || Grid.Objects[cell, (int)ObjectLayer.Building] == owner) return null;
            var building = owner.GetComponent<Building>();
            return building != null && building.Def.BuildLocationRule == rule ? building.Def.PrefabID : null;
        }

        /// <summary>在同一坐标做完整占地、科技与材料校验，使用原生建造流程。</summary>
        private static JObject CheckAndPlace(BuildingDef def, UnityEngine.GameObject preview, int cell, JObject args,
            bool place, bool ready, List<List<Tag>> valid, Orientation orientation)
        {
            string prefab = def.PrefabID;
            CellOffset[] offsets = BuildOrientation.Rotate(def.PlacementOffsets, orientation);
            bool allowed = def.IsValidPlaceLocation(preview, cell, orientation, out var reason);
            if (allowed && !BuildingWorldCompatibility.IsCompatible(def, cell, out reason)) allowed = false;
            foreach (var offset in offsets)
            {
                if (!Grid.IsCellOffsetValid(cell, offset))
                {
                    allowed = false;
                    reason = "Footprint outside explored region";
                    break;
                }
                int footprintCell = Grid.OffsetCell(cell, offset);
                if (!Grid.IsWorldValidCell(footprintCell) || Grid.WorldIdx[footprintCell] != ClusterManager.Instance.activeWorldId ||
                    !Grid.IsVisible(footprintCell))
                {
                    allowed = false;
                    reason = "Footprint outside explored region or active world";
                    break;
                }
            }
            if (!place) return JObject.FromObject(new
            {
                inventoryReady = SystemData.InventoryReady,
                ready,
                techComplete = Db.Get().TechItems.IsTechItemComplete(prefab),
                constructionSkill = ConstructionSkill(def),
                orientation = orientation.ToString(),
                offsets = BuildOrientation.Offsets(offsets, Orientation.Neutral),
                allowed,
                reason,
                wouldDig = allowed && offsets.Any(o => Grid.Solid[Grid.OffsetCell(cell, o)] && !Grid.Foundation[Grid.OffsetCell(cell, o)]),
                undermines = allowed && def.BuildLocationRule != BuildLocationRule.Tile
                    ? offsets.Select(o => SupportedBuilding(Grid.OffsetCell(cell, o))).Where(id => id != null).Distinct().ToArray()
                    : Array.Empty<string>(),
                missingSupport = MissingSupport(cell, def, offsets),
                pendingDig = allowed && offsets.Any(o => Grid.Objects[Grid.OffsetCell(cell, o), (int)ObjectLayer.DigPlacer] != null),
                reachable = Components.LiveMinionIdentities.Items.Any(d => d != null && d.GetComponent<Navigator>()?.CanReach(cell) == true),
                requirements = PlanScreen.Instance.GetBuildableState(def).ToString(),
                shortagePlanning = ShortagePlanning.Enabled,
                massKg = def.Mass,
                available = valid.Select(list => list.Select(t => SystemData.Resource(t.Name, true)).Where(r => (float)r["amount"] > 0)),
                choices = valid.Select(list => list.Select(t => t.Name))
            });
            if (!ready || !allowed) throw new InvalidOperationException("Building unavailable or location blocked: " + reason);
            var materials = args["materials"] as JArray;
            if (materials == null || materials.Count != valid.Count || materials.Count == 0)
                throw new ArgumentException("Expected one material per category");
            var selected = new List<Tag>();
            for (int i = 0; i < valid.Count; i++)
            {
                if (materials[i].Type != JTokenType.String || !valid[i].Any(t => t.Name == (string)materials[i]))
                    throw new ArgumentException("Invalid material at index " + i);
                Tag material = valid[i].First(t => t.Name == (string)materials[i]);
                if (ShortagePlanning.Enabled && !DiscoveredResources.Instance.IsDiscovered(material))
                    throw new ArgumentException("Undiscovered material at index " + i);
                selected.Add(material);
            }
            if (ElementLoader.GetElement(selected[0]) == null) throw new ArgumentException("Primary material must be an element");
            if (SandboxCommands.Enabled && !ShortagePlanning.Enabled && !def.MaterialsAvailable(selected, ClusterManager.Instance.activeWorld))
                throw new InvalidOperationException("Insufficient materials for ordinary construction");
            var links = SandboxBuild.Links(def, cell, args);
            var placed = def.TryPlace(preview, Grid.CellToPosCBC(cell, Grid.SceneLayer.Building), orientation, selected);
            if (placed == null) throw new InvalidOperationException("Game rejected construction");
            try
            {
                foreach (var link in links) SandboxBuild.Connect(link, cell);
            }
            catch (Exception e)
            {
                throw new InvalidOperationException("Site placed but links incomplete, inspect layers before retry: " + e.Message);
            }
            return JObject.FromObject(new { prefab, cell, orientation = orientation.ToString(), planned = true,
                siteY = placed.transform.position.y, connections = (int?)placed.GetComponent<KAnimGraphTileVisualizer>()?.Connections });
        }

        /// <summary>按朝向后的占地逐列检查地面或天花板支撑，只报告当前可见的非实心格。</summary>
        private static JArray MissingSupport(int anchor, BuildingDef def, CellOffset[] offsets)
        {
            var result = new JArray();
            bool onFloor = def.BuildLocationRule == BuildLocationRule.OnFloor;
            if (!onFloor && def.BuildLocationRule != BuildLocationRule.OnCeiling) return result;

            foreach (var column in offsets.GroupBy(offset => offset.x))
            {
                int edgeY = onFloor ? column.Min(offset => offset.y) : column.Max(offset => offset.y);
                var supportOffset = new CellOffset(column.Key, onFloor ? edgeY - 1 : edgeY + 1);
                if (!Grid.IsCellOffsetValid(anchor, supportOffset)) continue;
                int supportCell = Grid.OffsetCell(anchor, supportOffset);
                if (!Grid.IsWorldValidCell(supportCell) || Grid.WorldIdx[supportCell] != ClusterManager.Instance.activeWorldId ||
                    !Grid.IsVisible(supportCell) || Grid.Solid[supportCell]) continue;
                Vector2I position = Grid.CellToXY(supportCell);
                result.Add(new JObject { ["x"] = position.x, ["y"] = position.y });
            }
            return result;
        }

        /// <summary>按建筑实例编号调用原生菜单切换，避免直接改写 Operational 状态。</summary>
        internal static JObject Building(JObject args)
        {
            Only(args, "id", "enabled");
            int id = Int(args, "id", 0, int.MaxValue);
            if (args["enabled"]?.Type != JTokenType.Boolean) throw new ArgumentException("Expected enabled boolean");
            bool enabled = (bool)args["enabled"];
            foreach (var building in Components.BuildingCompletes)
            {
                if (building == null || building.GetComponent<KPrefabID>()?.InstanceID != id) continue;
                var button = building.GetComponent<BuildingEnabledButton>();
                if (button == null) throw new InvalidOperationException("No enable button");
                var toggle = building.GetComponent<Toggleable>();
                int index = (int)AccessTools.Field(typeof(BuildingEnabledButton), "ToggleIdx").GetValue(button);
                if ((button.IsEnabled ^ toggle.IsToggleQueued(index)) != enabled)
                    AccessTools.Method(typeof(BuildingEnabledButton), "OnMenuToggle").Invoke(button, null);
                bool queued = toggle.IsToggleQueued(index);
                if ((button.IsEnabled ^ queued) != enabled) throw new InvalidOperationException("Toggle not accepted");
                return JObject.FromObject(new { id, enabled = button.IsEnabled, queued, target = enabled });
            }
            throw new ArgumentException("Building not found");
        }

        /// <summary>设置或清空当前研究目标，原生系统会安排前置科技。</summary>
        internal static JObject ResearchTarget(JObject args, bool clear)
        {
            if (clear) Only(args);
            else Only(args, "techId");
            Tech tech = clear ? null : Db.Get().Techs.TryGet(Text(args, "techId"));
            if (!clear && (tech == null || tech.IsComplete())) throw new ArgumentException("Unknown or completed technology");
            Research.Instance.SetActiveResearch(tech, true);
            return SystemData.Read("research", 0, 200);
        }
    }
}
