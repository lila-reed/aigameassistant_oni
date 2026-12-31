using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>原生消耗品面板的个人饮食和用药许可。许可不代表物品一定可取。</summary>
    internal static class ConsumableRules
    {
        /// <summary>限定当前世界内的存活复制人，不对其他星球设置规则。</summary>
        private static IEnumerable<MinionIdentity> Crew(int world)
        {
            if (ClusterManager.Instance == null || ClusterManager.Instance.activeWorldId != world)
                throw new ArgumentException("Expected active world");
            foreach (var identity in Components.LiveMinionIdentities)
            {
                if (identity == null) continue;
                int cell = Grid.PosToCell(identity.gameObject);
                if (Grid.IsWorldValidCell(cell) && Grid.WorldIdx[cell] == world) yield return identity;
            }
        }

        /// <summary>按实际原生许可返回人员编号。不能读取名单时不以空列表冒充禁食。</summary>
        internal static JToken Permitted(int world, string prefab)
        {
            var ids = new JArray();
            bool any = false;
            foreach (var identity in Crew(world))
            {
                var component = identity.GetComponent<ConsumableConsumer>();
                var key = identity.GetComponent<KPrefabID>();
                if (component == null || key == null || key.InstanceID <= 0) return JValue.CreateNull();
                any = true;
                if (component.IsPermitted(prefab)) ids.Add(key.InstanceID);
            }
            if (!any) return JValue.CreateNull();
            return ids;
        }

        /// <summary>接受原生食物和药品的精确名称，拒绝其他物品或变体别名。</summary>
        private static string Validate(JObject data, out bool medicine, out bool discovered)
        {
            string prefab = McpInput.Text(data, "prefab");
            var tag = new Tag(prefab);
            GameObject target = Assets.GetPrefab(tag);
            if (target == null || target.GetComponent<KPrefabID>()?.PrefabTag.Name != prefab)
                throw new ArgumentException("Unknown consumable");
            medicine = target.GetComponent<MedicinalPill>() != null;
            if (!medicine && target.GetComponent<Edible>() == null)
                throw new ArgumentException("Expected an edible or medicine");
            discovered = DiscoveredResources.Instance != null && DiscoveredResources.Instance.IsDiscovered(tag);
            return prefab;
        }

        /// <summary>逐人区分玩家可编辑的开关和体质等固有限制。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "prefab");
            int world = McpInput.Int(query, "world", 0, 254, ClusterManager.Instance.activeWorldId);
            string prefab = Validate(query, out bool medicine, out bool discovered);
            var items = Crew(world).Select(identity => {
                var consumer = identity.GetComponent<ConsumableConsumer>();
                return new {
                    id = identity.GetComponent<KPrefabID>().InstanceID, name = identity.GetProperName(),
                    permitted = consumer?.IsPermitted(prefab), restricted = consumer?.IsDietRestricted(prefab)
                };
            }).ToArray();
            return JObject.FromObject(new { world, prefab, medicine, discovered, items });
        }

        /// <summary>使用与游戏菜单相同的开关，不强迫进食、取消任务或绕过体质限制。</summary>
        internal static JObject Apply(JObject args)
        {
            McpInput.Only(args, "world", "id", "prefab", "permitted");
            int world = McpInput.Int(args, "world", 0, 254);
            int id = McpInput.Int(args, "id", 1, int.MaxValue);
            if (args["permitted"]?.Type != JTokenType.Boolean) throw new ArgumentException("Expected permitted boolean");
            bool permitted = (bool)args["permitted"];
            string prefab = Validate(args, out bool medicine, out bool discovered);
            // 药品可在出现第一份库存前列入饮食面板，许可沿用原生菜单口径。食物仍需实际发现。
            bool menuMedicine = medicine && ConsumerManager.instance != null &&
                ConsumerManager.instance.isDiscovered(new Tag(prefab));
            if (!discovered && !menuMedicine) throw new InvalidOperationException("Undiscovered consumable");
            var identity = Crew(world).FirstOrDefault(i => i.GetComponent<KPrefabID>()?.InstanceID == id);
            var consumer = identity == null ? null : identity.GetComponent<ConsumableConsumer>();
            if (consumer == null || consumer.IsDietRestricted(prefab))
                throw new InvalidOperationException("Consumer unavailable or diet restricted");
            bool previous = consumer.IsPermitted(prefab);
            if (previous != permitted) consumer.SetPermitted(prefab, permitted);
            if (consumer.IsPermitted(prefab) != permitted) throw new InvalidOperationException("Permission not applied");
            return JObject.FromObject(new { world, id, prefab, medicine, previous, permitted, changed = previous != permitted });
        }
    }
}
