using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>查询和修改原生储存过滤设置，并对单个图层排入原生拆除工单。</summary>
    internal static class StockSettings
    {
        private const string GROUP_ID = "stock_settings";

        /// <summary>读取目标储存设施的可见原生过滤项、容量控制和清扫限制。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y", "layer", "id");
            if (McpInput.Text(query, "group") != GROUP_ID) throw new ArgumentException("group must be " + GROUP_ID);
            return Snapshot(FindStorage(query));
        }

        /// <summary>通过原生 TreeFilterable 和容量接口，只增删指定过滤项或修改 UI 支持的设置。</summary>
        internal static JObject Set(JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "layer", "id", "addTags", "removeTags", "capacityKg", "onlyFetchMarkedItems");
            StorageTarget target = FindStorage(args);
            JArray addValues = ParseTagList(args, "addTags");
            JArray removeValues = ParseTagList(args, "removeTags");
            if (addValues == null && removeValues == null && args["capacityKg"] == null && args["onlyFetchMarkedItems"] == null)
                throw new ArgumentException("Specify at least one setting to change");
            if (args["capacityKg"] != null && !IsNumber(args["capacityKg"]))
                throw new ArgumentException("capacityKg must be a finite number");
            if (args["onlyFetchMarkedItems"] != null && args["onlyFetchMarkedItems"].Type != JTokenType.Boolean)
                throw new ArgumentException("onlyFetchMarkedItems must be boolean");

            HashSet<Tag> add = ResolveAndValidateTags(target, addValues);
            HashSet<Tag> remove = ResolveAndValidateTags(target, removeValues);
            if (add.Overlaps(remove)) throw new ArgumentException("A tag cannot be added and removed in the same request");

            IUserControlledCapacity capacity = target.GameObject.GetComponent<IUserControlledCapacity>();
            if (capacity == null) capacity = target.GameObject.GetSMI<IUserControlledCapacity>();
            float capacityValue = 0f;
            if (args["capacityKg"] != null)
            {
                if (capacity == null || !capacity.ControlEnabled()) throw new InvalidOperationException("This storage has no native capacity control");
                capacityValue = (float)args["capacityKg"];
                if (float.IsNaN(capacityValue) || float.IsInfinity(capacityValue) || capacityValue < capacity.MinCapacity || capacityValue > capacity.MaxCapacity)
                    throw new ArgumentOutOfRangeException("capacityKg", "capacityKg must be within the native capacity control range");
            }
            if (args["onlyFetchMarkedItems"] != null && !target.Storage.allowSettingOnlyFetchMarkedItems)
                throw new InvalidOperationException("The native filter screen does not expose sweep-only mode for this storage");

            foreach (Tag tag in add) target.Filterable.AddTagToFilter(tag);
            foreach (Tag tag in remove) target.Filterable.RemoveTagFromFilter(tag);
            if (args["capacityKg"] != null) capacity.UserMaxCapacity = capacityValue;
            if (args["onlyFetchMarkedItems"] != null) target.Storage.SetOnlyFetchMarkedItems((bool)args["onlyFetchMarkedItems"]);

            JObject result = Snapshot(target);
            result["changedTagsAdded"] = new JArray(add.Select(tag => tag.Name));
            result["changedTagsRemoved"] = new JArray(remove.Select(tag => tag.Name));
            return result;
        }

        /// <summary>只对指定 ObjectLayer 上的 Deconstructable 建立原生拆除工作单。</summary>
        internal static JObject Deconstruct(JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "layer", "id");
            TargetLocation location = FindLocation(args);
            ObjectLayer layer = ParseLayer(McpInput.Text(args, "layer"));
            GameObject gameObject = Grid.Objects[location.Cell, (int)layer];
            if (gameObject == null || !gameObject.activeInHierarchy) throw new InvalidOperationException("No active object on the requested layer");
            KPrefabID prefab = gameObject.GetComponent<KPrefabID>();
            if (args["id"] != null && (prefab == null || prefab.InstanceID != McpInput.Int(args, "id", 1, int.MaxValue)))
                throw new ArgumentException("id does not match the object on the requested layer");
            Deconstructable deconstructable = gameObject.GetComponent<Deconstructable>();
            if (deconstructable == null || !deconstructable.allowDeconstruction)
                throw new InvalidOperationException("The object does not allow native deconstruction");
            if (deconstructable.IsMarkedForDeconstruction()) throw new InvalidOperationException("The object is already marked for deconstruction");

            // false keeps the regular work chore even when instant-build debug mode is enabled.
            deconstructable.QueueDeconstruction(userTriggered: false);
            if (!deconstructable.IsMarkedForDeconstruction()) throw new InvalidOperationException("Native deconstruction work order was not queued");
            return new JObject
            {
                ["action"] = "deconstruct",
                ["id"] = prefab == null ? -1 : prefab.InstanceID,
                ["prefab"] = prefab == null ? gameObject.name : prefab.PrefabTag.Name,
                ["world"] = location.World,
                ["x"] = location.X,
                ["y"] = location.Y,
                ["layer"] = layer.ToString(),
                ["markedForDeconstruction"] = true
            };
        }

        /// <summary>定位一个已完成且同时通过原生树形筛选器侧屏验证的储存建筑。</summary>
        private static StorageTarget FindStorage(JObject args)
        {
            TargetLocation location = FindLocation(args);
            var candidates = new List<StorageTarget>();
            if (args["layer"] != null) AddStorageCandidate(candidates, location.Cell, ParseLayer(McpInput.Text(args, "layer")), args);
            else for (int index = 0; index < (int)ObjectLayer.NumLayers; index++) AddStorageCandidate(candidates, location.Cell, (ObjectLayer)index, args);
            if (candidates.Count == 0) throw new ArgumentException("No completed storage with native filter settings at the target cell");
            if (candidates.Count > 1) throw new ArgumentException("Multiple storage targets found; specify layer");
            return candidates[0];
        }

        /// <summary>接受仅会出现在原生 TreeFilterableSideScreen 的目标。</summary>
        private static void AddStorageCandidate(List<StorageTarget> candidates, int cell, ObjectLayer layer, JObject args)
        {
            GameObject go = Grid.Objects[cell, (int)layer];
            if (go == null || !go.activeInHierarchy || go.GetComponent<BuildingComplete>() == null ||
                go.GetComponent<BuildingUnderConstruction>() != null || go.GetComponent<Building>() == null) return;
            KPrefabID prefab = go.GetComponent<KPrefabID>();
            if (args["id"] != null && (prefab == null || prefab.InstanceID != McpInput.Int(args, "id", 1, int.MaxValue))) return;
            TreeFilterable filter = go.GetComponent<TreeFilterable>();
            Storage storage = filter == null ? null : filter.GetFilterStorage();
            if (filter == null || storage == null || !filter.showUserMenu || !storage.showInUI ||
                go.GetComponent<FlatTagFilterable>() != null || go.GetSMI<StorageTile.Instance>() != null) return;
            if (candidates.Any(item => item.GameObject == go)) return;
            candidates.Add(new StorageTarget(cell, layer, go, filter, storage));
        }

        /// <summary>要求坐标处于当前活动世界且已揭示。</summary>
        private static TargetLocation FindLocation(JObject args)
        {
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world || world != ClusterManager.Instance.activeWorldId)
                throw new ArgumentException("Expected a visible cell in the active world");
            return new TargetLocation(cell, world, x, y);
        }

        /// <summary>生成储存设置和游戏发现目录的回读快照。</summary>
        private static JObject Snapshot(StorageTarget target)
        {
            KPrefabID prefab = target.GameObject.GetComponent<KPrefabID>();
            Grid.CellToXY(target.Cell, out int x, out int y);
            IUserControlledCapacity capacity = target.GameObject.GetComponent<IUserControlledCapacity>();
            if (capacity == null) capacity = target.GameObject.GetSMI<IUserControlledCapacity>();
            var categories = new HashSet<Tag>(target.Storage.storageFilters ?? new List<Tag>());
            var discovered = new HashSet<Tag>();
            if (DiscoveredResources.Instance != null)
            {
                foreach (Tag category in categories)
                {
                    if (!DiscoveredResources.Instance.IsDiscovered(category)) continue;
                    discovered.Add(category);
                    foreach (Tag item in DiscoveredResources.Instance.GetDiscoveredResourcesFromTag(category)) discovered.Add(item);
                }
            }
            return new JObject
            {
                ["group"] = GROUP_ID,
                ["id"] = prefab == null ? -1 : prefab.InstanceID,
                ["prefab"] = prefab == null ? target.GameObject.name : prefab.PrefabTag.Name,
                ["world"] = Grid.WorldIdx[target.Cell], ["x"] = x, ["y"] = y, ["layer"] = target.Layer.ToString(),
                ["acceptedTags"] = new JArray(target.Filterable.AcceptedTags.OrderBy(tag => tag.Name).Select(tag => tag.Name)),
                ["availableTags"] = new JArray(discovered.OrderBy(tag => tag.Name).Select(tag => tag.Name)),
                ["capacityControl"] = capacity != null && capacity.ControlEnabled(),
                ["capacityKg"] = capacity == null ? (JToken)JValue.CreateNull() : new JValue(capacity.UserMaxCapacity),
                ["minCapacityKg"] = capacity == null ? (JToken)JValue.CreateNull() : new JValue(capacity.MinCapacity),
                ["maxCapacityKg"] = capacity == null ? (JToken)JValue.CreateNull() : new JValue(capacity.MaxCapacity),
                ["amountStoredKg"] = target.Storage.MassStored(),
                ["onlyFetchMarkedItemsSupported"] = target.Storage.allowSettingOnlyFetchMarkedItems,
                ["onlyFetchMarkedItems"] = target.Storage.GetOnlyFetchMarkedItems()
            };
        }

        /// <summary>只允许目录中已发现且属于设备原生存储分类的 Tag。</summary>
        private static HashSet<Tag> ResolveAndValidateTags(StorageTarget target, JArray values)
        {
            var result = new HashSet<Tag>();
            if (values == null) return result;
            foreach (JToken token in values)
            {
                if (token.Type != JTokenType.String || string.IsNullOrWhiteSpace((string)token) || ((string)token).Length > 128)
                    throw new ArgumentException("Tag lists must contain nonempty tag IDs");
                string id = (string)token;
                Tag tag = TagManager.Create(id);
                if (tag == Tag.Invalid || !IsDiscoveredStorageTag(target.Storage, tag))
                    throw new ArgumentException("Tag is not a discovered option in this storage's native filter: " + id);
                if (!result.Add(tag)) throw new ArgumentException("Duplicate tag: " + id);
            }
            return result;
        }

        /// <summary>匹配原生侧屏显示的已发现分类或该分类下的已发现物品。</summary>
        private static bool IsDiscoveredStorageTag(Storage storage, Tag tag)
        {
            if (DiscoveredResources.Instance == null || storage.storageFilters == null) return false;
            foreach (Tag category in storage.storageFilters)
            {
                if (!DiscoveredResources.Instance.IsDiscovered(category)) continue;
                if (tag == category || DiscoveredResources.Instance.GetDiscoveredResourcesFromTag(category).Contains(tag)) return true;
            }
            return false;
        }

        /// <summary>读取可选标签数组，并拒绝空数组、重复项和过长输入。</summary>
        private static JArray ParseTagList(JObject args, string key)
        {
            if (args[key] == null) return null;
            JArray array = args[key] as JArray;
            if (array == null || array.Count == 0 || array.Count > 256) throw new ArgumentException(key + " must be an array with 1..256 tag IDs");
            return array;
        }

        /// <summary>检查 JSON 数字类型。</summary>
        private static bool IsNumber(JToken token) => token.Type == JTokenType.Float || token.Type == JTokenType.Integer;

        /// <summary>只接受有效 ObjectLayer 枚举名称。</summary>
        private static ObjectLayer ParseLayer(string value)
        {
            if (!Enum.TryParse(value, out ObjectLayer layer) || layer.ToString() != value || (int)layer < 0 || layer >= ObjectLayer.NumLayers)
                throw new ArgumentException("Invalid ObjectLayer: " + value);
            return layer;
        }

        /// <summary>已验证坐标。</summary>
        private sealed class TargetLocation
        {
            internal int Cell { get; }
            internal int World { get; }
            internal int X { get; }
            internal int Y { get; }
            internal TargetLocation(int cell, int world, int x, int y) { Cell = cell; World = world; X = x; Y = y; }
        }

        /// <summary>已验证的储存建筑及其原生过滤组件。</summary>
        private sealed class StorageTarget
        {
            internal int Cell { get; }
            internal ObjectLayer Layer { get; }
            internal GameObject GameObject { get; }
            internal TreeFilterable Filterable { get; }
            internal Storage Storage { get; }
            internal StorageTarget(int cell, ObjectLayer layer, GameObject gameObject, TreeFilterable filterable, Storage storage)
            { Cell = cell; Layer = layer; GameObject = gameObject; Filterable = filterable; Storage = storage; }
        }
    }
}
