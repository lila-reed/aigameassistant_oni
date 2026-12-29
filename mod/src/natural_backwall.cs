using System;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按需读取可见格的原生天然背景墙数据，不读取前景物质或建筑层。</summary>
    internal static class NaturalBackwall
    {
        /// <summary>严格解析 cells 专用开关。</summary>
        internal static bool Requested(string group, JObject query)
        {
            var token = query["backwall"];
            if (token != null && group != "cells")
                throw new ArgumentException("backwall 仅用于 cells");
            if (token != null && token.Type != JTokenType.Boolean)
                throw new ArgumentException("backwall 必须为布尔值");
            return (bool?)token == true;
        }

        /// <summary>使用 Region 已验证的可见性。读取失败让查询报错，不能把未知伪装成没有墙。</summary>
        internal static void Add(JObject row, int cell, Func<int, JObject> observe)
        {
            if ((bool?)row["visible"] != true) return;
            var fields = observe(cell) ?? throw new InvalidOperationException("无法读取天然背景墙");
            foreach (var field in fields.Properties()) row[field.Name] = field.Value;
        }

        internal static JObject Observe(int cell)
        {
            var wall = BackwallManager.At(cell);
            var element = wall.Element;
            return Describe(element != null && element.IsSolid ? element.id.ToString() : null,
                wall.Mass, wall.Temperature, Grid.IsCellOpenToSpace(cell), Grid.IsCellBiomeSpaceBiome(cell));
        }

        /// <summary>天然墙只认原生固相，人工背景在 layers 中读取。</summary>
        internal static JObject Describe(string element, float massKg, float temperatureK, bool openToSpace, bool spaceBiome)
        {
            return JObject.FromObject(new {
                backwall = element == null ? null : new { element, massKg, temperatureK },
                openToSpace, spaceBiome
            });
        }
    }
}
