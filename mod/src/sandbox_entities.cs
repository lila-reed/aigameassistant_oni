using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>经原生沙盒工具类别约束的实体生成、压力调整及动物清除操作。</summary>
    internal static class SandboxEntities
    {
        private const int MAX_LIMIT = 100;

        /// <summary>返回当前存档允许由原生沙盒生成器选择的有限实体清单。</summary>
        internal static JObject Read(JObject query)
        {
            if (query == null) throw new ArgumentNullException(nameof(query));
            McpInput.Only(query, "group", "offset", "limit", "search");
            int offset = McpInput.Int(query, "offset", 0, int.MaxValue, 0);
            int limit = McpInput.Int(query, "limit", 1, MAX_LIMIT, 50);
            string search = query["search"] == null ? "" : McpInput.Text(query, "search");
            var all = SpawnablePrefabs().Where(p => search.Length == 0 || p.PrefabID().Name.IndexOf(search, StringComparison.OrdinalIgnoreCase) >= 0 || p.GetProperName().IndexOf(search, StringComparison.OrdinalIgnoreCase) >= 0)
                .OrderBy(p => p.PrefabID().Name, StringComparer.OrdinalIgnoreCase).ToList();
            var items = new JArray();
            foreach (var prefab in all.Skip(offset).Take(limit))
                items.Add(new JObject { ["prefab"] = prefab.PrefabID().Name, ["name"] = prefab.GetProperName() });
            return new JObject { ["total"] = all.Count, ["items"] = items };
        }

        /// <summary>执行严格限定的沙盒实体动作；调用方负责沙盒开关、暂停及坐标校验。</summary>
        internal static JObject Execute(string action, JObject args, int cell)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            if (action == "sandbox_spawn_entity") return Spawn(args, cell);
            if (action == "sandbox_adjust_stress") return AdjustStress(args, cell);
            if (action == "sandbox_remove_critter") return RemoveCritters(args, cell);
            throw new ArgumentException("Unknown sandbox entity action: " + action, nameof(action));
        }

        private static JObject Spawn(JObject args, int cell)
        {
            McpInput.Only(args, "world", "x", "y", "prefab");
            string id = McpInput.Text(args, "prefab");
            GameObject prefab = SpawnablePrefabs().FirstOrDefault(p => p.PrefabID().Name == id)?.gameObject;
            if (prefab == null) throw new ArgumentException("Prefab is not in the native sandbox spawn allowlist");
            if (!Grid.IsValidBuildingCell(cell) || Grid.Solid[cell]) throw new InvalidOperationException("Cell cannot accept sandbox spawns");
            GameObject spawned;
            if (prefab.HasTag(GameTags.BaseMinion))
            {
                spawned = Util.KInstantiate(prefab).gameObject;
                spawned.name = prefab.name;
                Immigration.Instance.ApplyDefaultPersonalPriorities(spawned);
                TransformExtensions.SetLocalPosition(position: Grid.CellToPosCBC(cell, Grid.SceneLayer.Move), transform: spawned.transform);
                spawned.SetActive(true);
                new MinionStartingStats(prefab.PrefabID(), is_starter_minion: false).Apply(spawned);
                spawned.GetMyWorld().SetDupeVisited();
            }
            else
            {
                var anim = prefab.GetComponent<KBatchedAnimController>();
                Grid.SceneLayer layer = anim == null ? Grid.SceneLayer.Creatures : anim.sceneLayer;
                spawned = GameUtil.KInstantiate(prefab, Grid.CellToPosCBC(cell, layer), layer);
                if (spawned.GetComponent<Pickupable>() != null && !spawned.HasTag(GameTags.Creature)) spawned.transform.position += Vector3.up * (Grid.CellSizeInMeters / 3f);
                var chunk = spawned.GetComponent<ElementChunk>();
                if (chunk != null)
                {
                    var element = spawned.GetComponent<PrimaryElement>();
                    if (element != null && prefab.GetComponent<PrimaryElement>() != null) { element.Mass = 100f; element.Temperature = prefab.GetComponent<PrimaryElement>().Element.defaultValues.temperature; }
                }
                spawned.SetActive(true);
            }
            return Result(action: "sandbox_spawn_entity", cell, spawned == null ? null : spawned.GetComponent<KPrefabID>()?.PrefabID().Name);
        }

        private static JObject AdjustStress(JObject args, int cell)
        {
            McpInput.Only(args, "world", "x", "y", "delta");
            if (args["delta"]?.Type != JTokenType.Float && args["delta"]?.Type != JTokenType.Integer) throw new ArgumentException("Expected numeric delta");
            float delta = (float)args["delta"];
            if (float.IsNaN(delta) || float.IsInfinity(delta) || delta < -100f || delta > 100f) throw new ArgumentException("delta outside -100..100");
            int changed = 0;
            foreach (var identity in Components.LiveMinionIdentities)
            {
                if (identity == null || Grid.PosToCell(identity) != cell) continue;
                var stress = Db.Get().Amounts.Stress.Lookup(identity.gameObject);
                if (stress == null) continue;
                stress.ApplyDelta(-delta);
                changed++;
            }
            if (changed == 0) throw new InvalidOperationException("No duplicant at cell");
            var result = Result("sandbox_adjust_stress", cell); result["delta"] = -delta; result["affected"] = changed; return result;
        }

        private static JObject RemoveCritters(JObject args, int cell)
        {
            McpInput.Only(args, "world", "x", "y");
            var targets = Components.Health.Items.Where(h => h != null && Grid.PosToCell(h) == cell && h.GetComponent<KPrefabID>() != null && h.GetComponent<KPrefabID>().HasTag(GameTags.Creature) && h.GetComponent<MinionIdentity>() == null).Select(h => h.gameObject).Distinct().ToList();
            if (targets.Count == 0) throw new InvalidOperationException("No critter at cell");
            foreach (var target in targets) Util.KDestroyGameObject(target);
            var result = Result("sandbox_remove_critter", cell); result["affected"] = targets.Count; return result;
        }

        /// <summary>直接复用游戏为当前存档生成的实体列表。</summary>
        private static IEnumerable<KPrefabID> SpawnablePrefabs()
        {
            var options = SandboxToolParameterMenu.instance?.entitySelector?.options;
            if (options == null) throw new InvalidOperationException("Sandbox selector unavailable");
            return options.OfType<KPrefabID>().Where(p => p != null && p.GetComponent<Building>() == null);
        }

        private static JObject Result(string action, int cell, string prefab = null)
        {
            var xy = Grid.CellToXY(cell);
            var result = new JObject { ["action"] = action, ["cell"] = cell, ["x"] = xy.x, ["y"] = xy.y, ["world"] = (int)Grid.WorldIdx[cell] };
            if (prefab != null) result["prefab"] = prefab;
            return result;
        }

        /// <summary>将动作参数契约写入调用方提供的说明对象。</summary>
        internal static void Describe(JObject actions)
        {
            if (actions == null) throw new ArgumentNullException(nameof(actions));
            actions["sandbox_spawn_entity"] = "world,x,y,prefab：从 sandbox_entities 白名单选择实体，在目标格按原生沙盒生成器规则生成。";
            actions["sandbox_adjust_stress"] = "world,x,y,delta(-100..100)：对目标格复制人应用原生 Stress 数值反向增量；正值降低压力。";
            actions["sandbox_remove_critter"] = "world,x,y：移除目标格全部动物，按原生动物清除工具处理。";
        }
    }
}
