using System;
using System.Collections.Generic;
using System.Linq;
using Klei.AI;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>读取与设置原生的新复制人默认优先级、禁食列表和单门默认权限。</summary>
    internal static class DuplicantDefaults
    {
        private const string GROUP_ID = "duplicant_defaults";

        /// <summary>读取 Immigration 保存的默认工作组优先级和 ConsumerManager 默认禁食列表。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group");
            if (McpInput.Text(query, "group") != GROUP_ID) throw new ArgumentException("group must be " + GROUP_ID);
            Immigration immigration = Immigration.Instance;
            ConsumerManager consumers = ConsumerManager.instance;
            if (immigration == null || consumers == null) throw new InvalidOperationException("Duplicant defaults are unavailable");

            var priorities = Db.Get().ChoreGroups.resources
                .Where(group => group.userPrioritizable)
                .OrderBy(group => group.Id)
                .Select(group => new { choreGroup = group.Id, name = group.Name, priority = immigration.GetPersonalPriority(group) });
            List<Tag> available = AvailableDietTags(consumers);
            return JObject.FromObject(new
            {
                group = GROUP_ID,
                priorityMeaning = "Native Immigration default row. Saved per colony and used for new duplicants; it does not modify existing duplicants.",
                priorities,
                dietMeaning = "Native default forbidden consumable tags for new duplicants; it does not rewrite existing duplicants' individual permissions.",
                forbiddenDietTags = consumers.DefaultForbiddenTagsList.Select(tag => tag.Name).OrderBy(name => name),
                availableDietTags = available.Select(tag => tag.Name).OrderBy(name => name)
            });
        }

        /// <summary>设置 Immigration 默认行中一个可自定义工作组的优先级。</summary>
        internal static JObject SetPriority(JObject args)
        {
            Immigration immigration = Immigration.Instance;
            if (immigration == null) throw new InvalidOperationException("Duplicant priority defaults are unavailable");
            ISet<string> groups = new HashSet<string>(Db.Get().ChoreGroups.resources
                .Where(group => group.userPrioritizable).Select(group => group.Id), StringComparer.Ordinal);
            var byId = Db.Get().ChoreGroups.resources.Where(group => group.userPrioritizable)
                .ToDictionary(group => group.Id, StringComparer.Ordinal);
            return DuplicantDefaultContract.SetPriority(args, groups,
                id => immigration.GetPersonalPriority(byId[id]),
                (id, value) => immigration.SetPersonalPriority(byId[id], value));
        }

        /// <summary>设置原生新复制人默认禁食列表中某个已发现的食物或药品标签。</summary>
        internal static JObject SetDiet(JObject args)
        {
            ConsumerManager consumers = ConsumerManager.instance;
            if (consumers == null) throw new InvalidOperationException("Duplicant diet defaults are unavailable");
            List<Tag> available = AvailableDietTags(consumers);
            var tags = new HashSet<string>(available.Select(tag => tag.Name), StringComparer.Ordinal);
            var byName = available.ToDictionary(tag => tag.Name, StringComparer.Ordinal);
            return DuplicantDefaultContract.SetDiet(args, tags,
                name => consumers.DefaultForbiddenTagsList.Contains(byName[name]),
                (name, forbidden) =>
                {
                    Tag tag = byName[name];
                    if (forbidden)
                    {
                        if (!consumers.DefaultForbiddenTagsList.Contains(tag)) consumers.DefaultForbiddenTagsList.Add(tag);
                    }
                    else consumers.DefaultForbiddenTagsList.Remove(tag);
                });
        }

        /// <summary>限制可修改项为已发现、当前 DLC 可用的 Edible 或 MedicinalPill 预制体。</summary>
        private static List<Tag> AvailableDietTags(ConsumerManager consumers)
        {
            var tags = new HashSet<Tag>();
            foreach (GameObject prefab in Assets.GetPrefabsWithComponent<Edible>()) AddDiscovered(prefab, consumers, tags);
            foreach (GameObject prefab in Assets.GetPrefabsWithComponent<MedicinalPill>()) AddDiscovered(prefab, consumers, tags);
            return tags.OrderBy(tag => tag.Name, StringComparer.Ordinal).ToList();
        }

        /// <summary>只列入原生消费管理器标记为已发现的确切预制体标签。</summary>
        private static void AddDiscovered(GameObject prefab, ConsumerManager consumers, ISet<Tag> tags)
        {
            Tag? tag = prefab == null ? (Tag?)null : prefab.GetComponent<KPrefabID>()?.PrefabTag;
            if (tag.HasValue && tag.Value != Tag.Invalid && consumers.isDiscovered(tag.Value)) tags.Add(tag.Value);
        }
    }

    /// <summary>按目标门原生 AccessControl 修改、读取并回读默认权限映射。</summary>
    internal static class DoorSettings
    {
        private const string GROUP_ID = "door_settings";

        /// <summary>读取指定已发现门的默认权限。未列出的标签原生默认为 Both。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y", "layer");
            if (McpInput.Text(query, "group") != GROUP_ID) throw new ArgumentException("group must be " + GROUP_ID);
            DoorTarget target = FindTarget(query);
            return Snapshot(target);
        }

        /// <summary>只写目标门的默认权限，不改写任何成员的显式逐人权限。</summary>
        internal static JObject Set(JObject args)
        {
            ISet<string> keys = AvailableAccessKeys();
            Dictionary<string, Tag> tags = AvailableAccessTags().ToDictionary(tag => tag.Name, StringComparer.Ordinal);
            DoorTarget target = FindTarget(args);
            JObject result = DuplicantDefaultContract.SetDoorPermission(args, keys,
                key => target.Access.GetDefaultPermission(tags[key]).ToString(),
                (key, permission) => target.Access.SetDefaultPermission(tags[key], ParsePermission(permission).Value));
            JObject snapshot = Snapshot(target);
            foreach (JProperty property in snapshot.Properties()) result[property.Name] = property.Value?.DeepClone();
            result["changed"] = (string)result["previous"] != (string)result["permission"];
            return result;
        }

        /// <summary>构造门原生默认映射与可用复制人权限键目录。</summary>
        private static JObject Snapshot(DoorTarget target)
        {
            var permissions = new JArray(AvailableAccessTags().Select(tag => new JObject
            {
                ["tag"] = tag.Name,
                ["permission"] = target.Access.GetDefaultPermission(tag).ToString()
            }));
            Grid.CellToXY(target.Cell, out int x, out int y);
            KPrefabID prefab = target.GameObject.GetComponent<KPrefabID>();
            return new JObject
            {
                ["group"] = GROUP_ID,
                ["world"] = target.World,
                ["x"] = x,
                ["y"] = y,
                ["layer"] = target.Layer.ToString(),
                ["id"] = prefab == null ? -1 : prefab.InstanceID,
                ["prefab"] = prefab == null ? target.GameObject.name : prefab.PrefabTag.Name,
                ["defaultPermissions"] = permissions,
                ["availableAccessTags"] = new JArray(AvailableAccessTags().Select(tag => tag.Name)),
                ["unlistedTagDefault"] = AccessControl.Permission.Both.ToString(),
                ["memberPermissionMeaning"] = "A per-duplicant saved permission overrides this model default. Changing the Standard or Bionic model default affects current members without an explicit saved permission and future duplicants; explicit member permissions remain unchanged."
            };
        }

        /// <summary>返回门禁面板对复制人使用的标准或仿生模型键。</summary>
        private static List<Tag> AvailableAccessTags()
        {
            return new[]
            {
                GameTags.Minions.Models.Standard,
                GameTags.Minions.Models.Bionic
            }.Where(tag => tag != Tag.Invalid).Distinct().OrderBy(tag => tag.Name, StringComparer.Ordinal).ToList();
        }

        /// <summary>仅接受原生门禁 UI 为复制人取得的标准/仿生模型键。</summary>
        private static ISet<string> AvailableAccessKeys()
        {
            return new HashSet<string>(AvailableAccessTags().Select(tag => tag.Name), StringComparer.Ordinal);
        }

        /// <summary>定位当前活动且已揭示世界中唯一的完工门。</summary>
        private static DoorTarget FindTarget(JObject args)
        {
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world || world != ClusterManager.Instance.activeWorldId)
                throw new ArgumentException("Expected a visible cell in the active world");

            var candidates = new List<DoorTarget>();
            if (args["layer"] != null) AddCandidate(candidates, cell, ParseLayer(McpInput.Text(args, "layer")), world);
            else for (int index = 0; index < (int)ObjectLayer.NumLayers; index++) AddCandidate(candidates, cell, (ObjectLayer)index, world);
            if (candidates.Count == 0) throw new ArgumentException("No completed door with native access control at the target cell");
            if (candidates.Count > 1) throw new ArgumentException("Multiple doors found; specify layer");
            return candidates[0];
        }

        /// <summary>只接受具有 Door 与 AccessControl 原生组件的完工建筑。</summary>
        private static void AddCandidate(List<DoorTarget> candidates, int cell, ObjectLayer layer, int world)
        {
            GameObject gameObject = Grid.Objects[cell, (int)layer];
            if (gameObject == null || !gameObject.activeInHierarchy || gameObject.GetComponent<BuildingComplete>() == null ||
                gameObject.GetComponent<BuildingUnderConstruction>() != null || gameObject.GetComponent<Building>() == null ||
                gameObject.GetComponent<Door>() == null) return;
            AccessControl access = gameObject.GetComponent<AccessControl>();
            if (access == null || candidates.Any(item => item.GameObject == gameObject)) return;
            candidates.Add(new DoorTarget(cell, world, layer, gameObject, access));
        }

        /// <summary>验证 ObjectLayer 的精确枚举名称。</summary>
        private static ObjectLayer ParseLayer(string name)
        {
            if (!Enum.TryParse(name, out ObjectLayer layer) || layer.ToString() != name || (int)layer < 0 || layer >= ObjectLayer.NumLayers)
                throw new ArgumentException("Invalid layer");
            return layer;
        }

        /// <summary>解析门的四种原生方向权限。</summary>
        private static AccessControl.Permission? ParsePermission(string name)
        {
            if (!Enum.TryParse(name, false, out AccessControl.Permission permission) || permission.ToString() != name) return null;
            return permission;
        }

        /// <summary>保存单扇门的只读定位信息和原生访问组件。</summary>
        private sealed class DoorTarget
        {
            internal readonly int Cell, World;
            internal readonly ObjectLayer Layer;
            internal readonly GameObject GameObject;
            internal readonly AccessControl Access;
            internal DoorTarget(int cell, int world, ObjectLayer layer, GameObject gameObject, AccessControl access)
            { Cell = cell; World = world; Layer = layer; GameObject = gameObject; Access = access; }
        }
    }
}

