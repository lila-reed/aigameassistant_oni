using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class CompatCgm
    {
        private static object SkyOptions(Assembly mod)
        {
            Type assets = RequireType(mod, "ClusterTraitGenerationManager.ModAssets");
            return new
            {
                sunlight = SkyValues(Get(assets, null, "SunlightFixedTraits")),
                radiation = SkyValues(Get(assets, null, "CosmicRadiationFixedTraits"))
            };
        }

        private static object[] SkyValues(object value)
        {
            IDictionary values = value as IDictionary;
            if (values == null) throw new InvalidOperationException("CGM sky options are unavailable");
            return values.Keys.Cast<object>()
                .Select(key => new { id = Text(key), value = Convert.ToInt32(values[key]) })
                .OrderByDescending(option => option.value)
                .Cast<object>()
                .ToArray();
        }

        private static object ReadSky(object item)
        {
            if (item == null) throw new ArgumentNullException("item");
            return new
            {
                sunlight = Text(Call(item, "GetSunlightValue")),
                radiation = Text(Call(item, "GetRadiationValue"))
            };
        }

        private static void CheckSky(Assembly mod, object item, JObject edit)
        {
            if (item == null) throw new ArgumentNullException("item");
            if (edit == null) throw new ArgumentNullException("edit");
            foreach (string field in new[] { "sunlight", "radiation" })
            {
                if (edit[field] == null || edit[field].Type == JTokenType.Null) continue;
                if (edit[field].Type != JTokenType.String) throw new ArgumentException(field + " must be a CGM sky option ID");
                if (field == "radiation" && !DlcManager.IsExpansion1Active())
                    throw new ArgumentException("CGM radiation settings require Spaced Out");
                string id = RequiredString(edit, field);
                Type assets = RequireType(mod, "ClusterTraitGenerationManager.ModAssets");
                IDictionary options = Get(assets, null, field == "sunlight" ? "SunlightFixedTraits" : "CosmicRadiationFixedTraits") as IDictionary;
                if (options == null || !options.Contains(id)) throw new ArgumentException("Unknown CGM " + field + " option: " + id);
            }
        }

        private static void ApplySky(Assembly mod, object item, JObject edit, Stack<System.Action> undo)
        {
            CheckSky(mod, item, edit);
            if (undo == null) throw new ArgumentNullException("undo");
            string sunlight = OptionalString(edit, "sunlight");
            string radiation = OptionalString(edit, "radiation");
            if (sunlight == null && radiation == null) return;
            var world = Get(item.GetType(),item,"world");
            var fixedTraits = (IList)Get(world.GetType(),world,"fixedTraits");
            var before = fixedTraits.Cast<object>().ToArray();
            undo.Push(()=>{ fixedTraits.Clear(); foreach(var trait in before) fixedTraits.Add(trait); });

            if (sunlight != null)
            {
                Call(item, "SetSunlightValue", sunlight);
                if (Text(Call(item, "GetSunlightValue")) != sunlight)
                    throw new InvalidOperationException("CGM sunlight readback differs");
            }
            if (radiation != null)
            {
                Call(item, "SetRadiationValue", radiation);
                if (Text(Call(item, "GetRadiationValue")) != radiation)
                    throw new InvalidOperationException("CGM radiation readback differs");
            }
        }

        private static void VerifySky(object item, JObject edit)
        {
            if (edit["sunlight"] != null && edit["sunlight"].Type != JTokenType.Null
                && Text(Call(item, "GetSunlightValue")) != RequiredString(edit, "sunlight"))
                throw new InvalidOperationException("CGM sunlight readback differs");
            if (edit["radiation"] != null && edit["radiation"].Type != JTokenType.Null
                && Text(Call(item, "GetRadiationValue")) != RequiredString(edit, "radiation"))
                throw new InvalidOperationException("CGM radiation readback differs");
        }
    }
}
