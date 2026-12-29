using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>读取原生移取或放生设备。容量来自设备自己的上次计数，查询不触发重新计数或派工。</summary>
    internal static class CritterTransfer
    {
        private const int TagLimit = 64;

        internal static void Describe(GameObject go, JObject fields)
        {
            var tracker = go.GetComponent<BaggableCritterCapacityTracker>();
            if (tracker == null) return;
            var delivery = go.GetComponent<CreatureDeliveryPoint>();
            var capture = go.GetSMI<FixedCapturePoint.Instance>();
            if (delivery == null && capture == null) return;

            var filter = go.GetComponent<TreeFilterable>();
            JObject result = Counts(tracker.creatureLimit, tracker.storedCreatureCount, tracker.maximumCreatures,
                tracker.requireLiquidOffset, tracker.filteredCount, filter?.AcceptedTags?.Select(t => t.Name));
            fields["critterTransfer"] = result;
            DescribeOccupants(go, result);
            JObject dropOff = null, pickUp = null;
            if (delivery != null)
            {
                dropOff = new JObject { ["logicEnabled"] = delivery.LogicEnabled() };
                if (delivery.smi != null)
                {
                    dropOff["operational"] = delivery.smi.IsOperational;
                    dropOff["droppingAll"] = delivery.smi.isDroppingAllCreatures;
                }
            }
            if (capture != null)
            {
                pickUp = new JObject {
                    ["operational"] = capture.IsOperational,
                    ["automated"] = capture.GetAutomated(),
                    ["allowBabies"] = capture.def.allowBabies,
                    ["hasTarget"] = !capture.targetCapturable.IsNullOrStopped(),
                    ["capturing"] = capture.isCurrentlyCapturingCreature,
                    ["shouldApproach"] = capture.shouldCreatureGoGetCaptured
                };
                bool fish = go.GetComponent<KPrefabID>()?.PrefabTag.Name == "FishPickUp";
                AddPickUpWork(pickUp, fish, RancherCell(go, capture));
            }
            DescribeKinds(result, dropOff, pickUp);

            var straw = go.GetComponent<BuildingPointStraw>();
            if (straw == null) return;
            int origin = Grid.PosToCell(go), tip = straw.GetStrawCell();
            if (!Grid.IsValidCell(origin) || !Grid.IsWorldValidCell(origin) || !Grid.IsVisible(origin) ||
                !Grid.IsValidCell(tip) || !Grid.IsWorldValidCell(tip) || !Grid.IsVisible(tip) ||
                Grid.WorldIdx[origin] != Grid.WorldIdx[tip]) return;
            Grid.CellToXY(tip, out int x, out int y);
            result["straw"] = new JObject {
                ["x"] = x, ["y"] = y, ["currentDepth"] = straw.currentDepth,
                ["maxDepth"] = straw.maxDepth, ["inLiquid"] = straw.isInLiquid
            };
        }

        private static JObject RancherCell(GameObject go, FixedCapturePoint.Instance capture)
        {
            int origin = Grid.PosToCell(go);
            if (!Grid.IsValidCell(origin) || !Grid.IsWorldValidCell(origin) || !Grid.IsVisible(origin)) return null;
            int cell = capture.GetRancherInteractCell();
            if (!Grid.IsValidCell(cell) || !Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) ||
                Grid.WorldIdx[cell] != Grid.WorldIdx[origin]) return null;
            Grid.CellToXY(cell, out int x, out int y);
            return new JObject { ["world"] = (int)Grid.WorldIdx[cell], ["x"] = x, ["y"] = y };
        }

        internal static void AddPickUpWork(JObject pickUp, bool fish, JObject rancherCell)
        {
            if (rancherCell != null) pickUp["rancherCell"] = rancherCell.DeepClone();
            if (!fish) return;
            pickUp["requiresRancher"] = true;
            pickUp["requiredPerk"] = "CanWrangleCreatures";
        }

        // 旧放生点可同时带有原生捕捉组件。顶层保留原有放生语义，分别报告两个组件的状态。
        internal static void DescribeKinds(JObject result, JObject dropOff, JObject pickUp)
        {
            JObject primary = dropOff ?? pickUp;
            if (primary == null) return;
            result["kind"] = dropOff != null ? "dropOff" : "pickUp";
            foreach (var property in primary.Properties()) result[property.Name] = property.Value.DeepClone();
            if (dropOff != null && pickUp != null) result["pickUp"] = pickUp.DeepClone();
        }

        // 数量滑杆的 storedCreatureCount 是房间/水域计数，另列真正被设备保管的活体。
        private static void DescribeOccupants(GameObject go, JObject result)
        {
            var storage = go.GetComponent<TreeFilterable>()?.GetFilterStorage();
            if (storage == null || !storage.showInUI || storage.items == null || storage.gameObject != go) return;
            var animals = new List<JObject>();
            foreach (var obj in storage.items)
            {
                if (obj == null) continue;
                var prefab = obj.GetComponent<KPrefabID>();
                if (prefab == null || !prefab.HasTag(GameTags.Creature) || prefab.HasTag(GameTags.Dead) ||
                    obj.GetComponent<Pickupable>()?.storage != storage) continue;
                animals.Add(new JObject
                {
                    ["speciesId"] = prefab.PrefabTag.Name,
                    ["id"] = prefab.InstanceID,
                    ["sessionObjectId"] = obj.GetInstanceID(),
                    ["bagged"] = prefab.HasTag(GameTags.Creatures.Bagged)
                });
            }
            result["insideStation"] = Occupants(animals);
        }

        internal static JObject Occupants(IEnumerable<JObject> animals)
        {
            const int limit = 12;
            var rows = animals.OrderBy(a => (string)a["speciesId"], StringComparer.Ordinal)
                .ThenBy(a => (int)a["id"]).ThenBy(a => (int)a["sessionObjectId"]).ToArray();
            return new JObject
            {
                ["count"] = rows.Length,
                ["items"] = new JArray(rows.Take(limit)),
                ["truncated"] = rows.Length > limit
            };
        }

        internal static JObject Counts(int limit, int stored, int maximum, bool swimming, bool filtered,
            IEnumerable<string> accepted)
        {
            // 水中设备调用 GetFishInPondCount，并且始终传入自身的过滤表。
            var result = new JObject {
                ["creatureLimit"] = limit,
                ["storedCreatureCount"] = stored,
                ["maximumCreatures"] = maximum,
                ["countScope"] = swimming ? "filteredPond" : filtered ? "filteredRoom" : "room"
            };
            if (accepted == null) return result;
            string[] tags = accepted.OrderBy(t => t, StringComparer.Ordinal).ToArray();
            result["acceptedTags"] = new JArray(tags.Take(TagLimit));
            result["acceptedTagCount"] = tags.Length;
            result["acceptedTagsTruncated"] = tags.Length > TagLimit;
            return result;
        }
    }
}
