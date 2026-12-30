using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Klei.CustomSettings;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class CompatCgm
    {
        // 两类共用档位，但碎片会替换星球，只有单独确认重抽才改当前配对。
        private static IEnumerable<MixingSettingConfig> MixingOptions()
        {
            return CustomGameSettings.Instance.MixingSettings.Values.OfType<MixingSettingConfig>()
                .Where(c=>c is SubworldMixingSettingConfig || c is WorldMixingSettingConfig)
                .Where(c=>DlcManager.IsAllContentSubscribed(c.required_content))
                .OrderBy(c=>c.id,StringComparer.Ordinal);
        }

        private static object ReadMixing()
        {
            var settings = CustomGameSettings.Instance;
            return MixingOptions().Select(c=>new {
                c.id, name=c.label, dlc=c.dlcIdFrom,
                kind=c is WorldMixingSettingConfig ? "fragment" : "biome",
                parentLevel=!string.IsNullOrEmpty(c.dlcIdFrom) && settings.MixingSettings.ContainsKey(c.dlcIdFrom)
                    ? settings.GetCurrentMixingSettingLevel(c.dlcIdFrom).id : null,
                level=settings.GetCurrentMixingSettingLevel(c).id,
                levels=c.levels.Select(level=>level.id).ToArray()
            }).ToArray();
        }

        private static Dictionary<SettingConfig,string> MixingChanges(JObject changes)
        {
            var options = MixingOptions().ToDictionary(c=>c.id);
            var result = new Dictionary<SettingConfig,string>();
            var settings = CustomGameSettings.Instance;
            foreach (var change in changes.Properties())
            {
                if (!options.TryGetValue(change.Name,out var config) || change.Value.Type != JTokenType.String
                    || !config.levels.Any(level=>level.id==(string)change.Value))
                    throw new ArgumentException("Unknown CGM mixing option or level");
                if ((string)change.Value != SubworldMixingSettingConfig.DisabledLevelId
                    && !string.IsNullOrEmpty(config.dlcIdFrom)
                    && settings.MixingSettings.TryGetValue(config.dlcIdFrom,out var parent)
                    && parent is DlcMixingSettingConfig dlc)
                    result[dlc] = dlc.on_level.id;
                result[config] = (string)change.Value;
            }
            return result;
        }

        private static void RollFragments(Assembly mod,object cluster,Stack<System.Action> undo)
        {
            Type manager=RequireType(mod,MANAGER);
            var pairs=(System.Collections.IDictionary)Get(cluster.GetType(),cluster,"MixingWorldsWithTarget");
            var prior=pairs.Keys.Cast<object>().ToDictionary(key=>key,key=>pairs[key]);
            undo.Push(()=>{
                manager.GetMethod("RemoveActiveMixingAsteroids",FLAGS).Invoke(null,null);
                pairs.Clear();
                foreach(var p in prior)pairs[p.Key]=p.Value;
            });
            var flag=manager.GetField("RerollMixingsWithSeedChange",FLAGS);
            var saved=flag.GetValue(null);
            try
            {
                flag.SetValue(null,true);
                manager.GetMethod("RerollMixings",FLAGS).Invoke(null,null);
            }
            finally { flag.SetValue(null,saved); }
        }

        // CGM 默认在每次设置变化时重抽整星。单改档位时保留原有星球。
        private static void SetMixing(Assembly mod, SettingConfig config, string level)
        {
            var manager=RequireType(mod,MANAGER);
            var reroll=manager.GetField("RerollMixingsWithSeedChange",FLAGS);
            var previous=reroll.GetValue(null);
            try
            {
                reroll.SetValue(null,false);
                CustomGameSettings.Instance.SetMixingSetting(config,level);
            }
            finally { reroll.SetValue(null,previous); }
        }

        private static void ApplyMixing(Assembly mod,Dictionary<SettingConfig,string> changes,Stack<System.Action> undo)
        {
            foreach (var change in changes)
            {
                var config=change.Key;
                string old=CustomGameSettings.Instance.GetCurrentMixingSettingLevel(config).id;
                if(old==change.Value) continue;
                undo.Push(()=>SetMixing(mod,config,old));
                SetMixing(mod,config,change.Value);
            }
        }
    }
}
