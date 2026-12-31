using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;
using Button = UnityEngine.UI.Button;
using Image = UnityEngine.UI.Image;
using Label = UnityEngine.UI.Text;
using InputField = UnityEngine.UI.InputField;

namespace Lila.OniMcp
{
    /// <summary>编辑与施工分离，仅玩家确认后在当前世界施工。</summary>
    public sealed partial class ChatWindow
    {
        private const int EDIT_WIDTH=346, EDIT_HEIGHT=710;
        private const string MARK_NOTE="markNote";
        private static readonly string[] LayerNames={"建筑","背景墙","管道","电线","内容物"};
        private static readonly string[] NoteNames={"名称","功能与效能","建造","启动","备注"};
        /// <summary>世界切换保留各自的草稿，卸载存档时清除。</summary>
        private sealed class Editor
        {
            internal BlueprintSheet Sheet=new BlueprintSheet();
            internal BlueprintSheet Undo;
            internal readonly HashSet<string> Kinds=new HashSet<string>(BlueprintSheet.Kinds);
            internal int Selected;
            internal string Field="function";
            internal bool Shared;
            /// <summary>玩家私库导入后隔离本次草稿，测试接口也不得代为分享。</summary>
            internal bool LocalDraft;
        }
        private static readonly Dictionary<int,Editor> editors=new Dictionary<int,Editor>();
        private Editor editor;
        private RectTransform console,background,sidebar;
        private BlueprintCanvas canvasMap;
        private Button blueprintLauncher;
        private Label stats,hint,markTitle;
        private InputField noteInput,titleInput;
        private bool updating,atRight;
        private int editorWorld;
        /// <summary>仅在沙盒回归的一次主线程调用中替代系统剪贴板。</summary>
        private string testBuffer;
        private readonly Dictionary<string,Button> blueprintButtons=new Dictionary<string,Button>();
        /// <summary>入口位于 Lila 顶栏。</summary>
        private void InstallBlueprint(RectTransform panel,RectTransform shade)
        {
            console=panel; background=shade;

        }

        /// <summary>按钮和测试入口执行完全相同的 UI 操作。</summary>
        private void Control(string key,string label,int x,int y,int w,System.Action action)
        {
            var button=MakeButton(sidebar,label,x,y,w,32,DARK,()=>SafeEdit(action));
            button.GetComponentInChildren<Label>().fontSize=15;
            blueprintButtons.Add(key,button);
        }

        /// <summary>用户输入或游戏数据异常仅提示，不关闭编辑器。</summary>
        private void SafeEdit(System.Action action)
        {
            try
            {
                if (editorWorld!=ClusterManager.Instance.activeWorldId) { CloseBlueprint(); return; }
                action();
            }
            catch (Exception error)
            {
                if (hint!=null) hint.text="未完成 · "+error.Message;
                if (!(error is ArgumentException)) Debug.LogWarning("[Lila.OniMcp] Blueprint: "+error);
            }
        }

        /// <summary>输入框在切换字段时保留原文。禁用富文本。</summary>
        private InputField EditorInput(string placeholder,int y,int height,bool title)
        {
            var edit=Box(sidebar,"Lila.Blueprint.Field",14,y,318,height,DARK);
            var value=TextAt(edit,"",16,9,5,300,height-10,Color.white,TextAnchor.UpperLeft);
            var empty=TextAt(edit,placeholder,15,9,5,300,height-10,MUTED,TextAnchor.UpperLeft);
            value.verticalOverflow=VerticalWrapMode.Overflow;
            var field=edit.gameObject.AddComponent<InputField>();
            field.targetGraphic=edit.GetComponent<Image>();
            field.textComponent=value; field.placeholder=empty;
            field.lineType=title?InputField.LineType.SingleLine:InputField.LineType.MultiLineNewline;
            field.characterLimit=title?80:2000;
            return field;
        }

        /// <summary>只有蓝图的说明输入框可以修改蓝图草稿。</summary>
        private InputField NoteField(string placeholder,int y,int height,bool title)
        {
            var field=EditorInput(placeholder,y,height,title);
            field.onValueChanged.AddListener(text=>{
                if (updating || editor==null) return;
                if (title) editor.Sheet.Notes["title"]=text;
                else if (editor.Field==MARK_NOTE)
                {
                    if (!editor.Sheet.Marks.TryGetValue(editor.Selected,out var mark)) return;
                    mark["note"]=text;
                }
                else editor.Sheet.Notes[editor.Field]=text;
                editor.Shared=false;
                RefreshButtons();
            });
            return field;
        }

        /// <summary>蓝图和区域共用地图拦截层、缩放与侧栏，数据彼此独立。</summary>
        private void OpenMap(string name,int height)
        {
            input.DeactivateInputField();
            var map=Box(background,name,0,0,0,0);
            map.anchorMin=Vector2.zero; map.anchorMax=Vector2.one;
            map.pivot=Vector2.one*0.5f; map.offsetMin=map.offsetMax=Vector2.zero;
            canvasMap=map.gameObject.AddComponent<BlueprintCanvas>();
            canvasMap.Hint=text=>hint.text=text;
            sidebar=Box(background,name+".Editor",0,0,EDIT_WIDTH,height,PANEL);
            background.GetComponent<Image>().color=Color.clear;
            console.gameObject.SetActive(false);
            CheckEditorWorld();
        }

        /// <summary>全屏透明交互层与可换边的说明面板。</summary>
        private void OpenBlueprint()
        {
            if (canvasMap!=null) return;
            instantBuild=false;
            editorWorld=ClusterManager.Instance.activeWorldId;
            if (!editors.TryGetValue(editorWorld,out editor)) editors[editorWorld]=editor=new Editor();
            OpenMap("Lila.Blueprint",EDIT_HEIGHT);
            // 保留地图操作空间，等宽标签随编辑侧栏换边和缩放。
            var nav=Box(sidebar,"PageTabs",0,-40,EDIT_WIDTH,40,PANEL);
            for(int i=0;i<Pages.Length;i++)
            {
                int index=i;
                var tab=MakeButton(nav,Titles[i],4+85*i,4,82,32,i==3?ACCENT:TOOLBAR,
                    ()=>{if(index!=3) ShowPage(Pages[index]);});
                tab.GetComponentInChildren<Label>().fontSize=14;
            }
            CheckEditorWorld();
            canvasMap.Mode="add";
            canvasMap.Commit=(first,last)=>SafeEdit(()=>SelectArea(first,last));
            Box(sidebar,"Header",0,0,EDIT_WIDTH,48,DARK);
            Box(sidebar,"Accent",0,0,5,48,ACCENT);
            TextAt(sidebar,"构建蓝图",21,16,0,130,48,Color.white);
            Control("side","换边",202,8,58,()=>{ atRight=!atRight; CheckEditorWorld(); });
            Control("close","返回",267,8,65,CloseBlueprint);
            TextAt(sidebar,"框选图层",15,14,51,132,25,MUTED);
            TextAt(sidebar,"亮色为选中",14,202,51,128,25,MUTED,TextAnchor.MiddleRight);
            int[] widths={54,69,54,54,67};
            int cursor=14;
            for (int i=0;i<LayerNames.Length;i++)
            {
                string key=BlueprintSheet.Kinds[i];
                Control(key,LayerNames[i],cursor,79,widths[i],()=>{
                    if (!editor.Kinds.Remove(key)) editor.Kinds.Add(key);
                    RefreshButtons();
                });
                cursor+=widths[i]+5;
            }
            Control("add","＋ 补选",14,121,103,()=>Mode("add"));
            Control("erase","－ 删选",122,121,102,()=>Mode("erase"));
            Control("mark","数字标记",229,121,103,()=>Mode("mark"));
            stats=TextAt(sidebar,"",15,15,158,316,27,GREEN);
            Control("undo","撤销上步",14,190,102,UndoSheet);
            Control("clear","清空",122,190,70,()=>Change(new BlueprintSheet()));
            Control("drop","删除当前标记",198,190,134,DropMark);
            Box(sidebar,"Separator",14,234,318,1,TOOLBAR);
            titleInput=NoteField("蓝图名称",246,34,true);
            for(int i=1;i<NoteNames.Length;i++)
            {
                string key=BlueprintSheet.Fields[i];
                Control(key,NoteNames[i],i==1?14:118+(i-2)*73,289,i==1?99:68,()=>ChooseNote(key));
            }
            Control("prev","‹",14,329,38,()=>NextMark(-1));
            Control(MARK_NOTE,"标记说明",57,329,218,()=>ChooseNote(MARK_NOTE));
            markTitle=blueprintButtons[MARK_NOTE].GetComponentInChildren<Label>();
            Control("next","›",280,329,52,()=>NextMark(1));
            noteInput=NoteField("填写当前栏目，切换栏目自动保留。",369,89,false);
            Control("paste","粘贴定位",14,470,102,()=>Mode("paste"));
            Control("copy","复制 JSON",122,470,103,()=>{
                string json=editor.Sheet.Serialize();
                if(testBuffer!=null) testBuffer=json;
                else GUIUtility.systemCopyBuffer=json;
                hint.text="已复制整份蓝图 JSON";
            });
            Control("importText","导入文本",230,470,102,ShowImport);
            Control("save","存入本地",14,510,102,SaveSheet);
            Control("library","本地蓝图库",122,510,103,()=>ShowLibrary(0));
            Control("share","分享给助手",230,510,102,()=>{
                if(!editor.Shared) editor.Sheet.Serialize();
                editor.Shared=!editor.Shared; RefreshButtons();
                hint.text=editor.Shared?"助手可只读当前蓝图。编辑后自动取消分享。":"已取消分享";
            });
            Control("locate","定位建造",14,550,102,()=>Mode("locate"));
            Control("instant","普通施工",122,550,103,ToggleBuildMode);
            Control("build","确认建造",230,550,102,ConfirmBuild);
            Control("shortage","缺料规划 关",14,588,142,ToggleShortagePlanning);
            TextAt(sidebar,"允许缺料时下单，材料仍需运到现场。",14,163,588,169,32,MUTED,TextAnchor.MiddleLeft);
            hint=TextAt(sidebar,"",14,15,626,316,72,MUTED);
            RefreshSheet();
            Mode("add");
        }

        /// <summary>匹配屏幕大小。换世界后停止旧世界的编辑。</summary>
        private void CheckEditorWorld()
        {
            if (editorWorld!=ClusterManager.Instance.activeWorldId) { CloseBlueprint(); return; }
            Rect size=background.rect;
            float extra=rangeCode==null && sidebar.sizeDelta.y==EDIT_HEIGHT ? 40f : 0f;
            float scale=Mathf.Min(1f,(size.height-20)/(sidebar.sizeDelta.y+extra),(size.width-20)/EDIT_WIDTH);
            sidebar.localScale=Vector3.one*Mathf.Max(0.1f,scale);
            sidebar.anchorMin=sidebar.anchorMax=sidebar.pivot=new Vector2(atRight?1:0,0.5f);
            sidebar.anchoredPosition=new Vector2(atRight?-12:12,extra*scale/2);
        }

        /// <summary>退出时保留本次会话内的草稿。</summary>
        private void CloseBlueprint()
        {
            if (canvasMap==null) return;
            CloseDialog(); pendingJson=null; buildReady=false;
            Destroy(canvasMap.gameObject); Destroy(sidebar.gameObject);
            blueprintButtons.Clear(); canvasMap=null; rangeCode=null;
            console.gameObject.SetActive(true);
            background.GetComponent<Image>().color=new Color(0.03f,0.03f,0.09f,0.57f);
        }

        /// <summary>选区模式不改变原生游戏工具。</summary>
        private void Mode(string mode)
        {
            pendingJson=null;
            located=false;
            buildReady=false;
            canvasMap.Mode=mode;
            hint.text=mode=="locate"?"点击地图指定左下角并预检，可反复定位。确认建造前不会下单。":
                mode=="paste"?"点击地图选择粘贴左下角，替换草稿。不会施工。":
                mode=="mark"?"点击地图添加或选中编号，再填写说明。":
                mode=="erase"?"拖动删除所选图层，多格设备会整件移除。":
                "左键拖动补选 · 滚轮缩放 · 中键平移\n草稿只保留到退出存档，请复制或保存。";
            RefreshButtons();
        }

        /// <summary>编号及说明选择。</summary>
        private void ChooseNote(string field)
        {
            if(field==MARK_NOTE && !editor.Sheet.Marks.ContainsKey(editor.Selected)) return;
            editor.Field=field; RefreshButtons();
            updating=true;
            try
            {
                noteInput.characterLimit=field==MARK_NOTE?1000:2000;
                noteInput.text=field==MARK_NOTE?(string)editor.Sheet.Marks[editor.Selected]["note"]:(string)editor.Sheet.Notes[field];
            }
            finally { updating=false; }
        }

        /// <summary>按编号循环浏览。</summary>
        private void NextMark(int delta)
        {
            var keys=editor.Sheet.Marks.Keys.ToList();
            if(keys.Count==0) return;
            editor.Selected=keys[(keys.IndexOf(editor.Selected)+delta+keys.Count)%keys.Count];
            ChooseNote(MARK_NOTE);
        }

        /// <summary>删除所选编号，其他编号保持稳定。</summary>
        private void DropMark()
        {
            var changed=editor.Sheet.Copy();
            if(changed.Marks.Remove(editor.Selected)) Change(changed);
        }

        /// <summary>更新筛选、工具和说明栏目选中态。</summary>
        private void RefreshButtons()
        {
            var sheet=editor.Sheet;
            bool marked=sheet.Marks.TryGetValue(editor.Selected,out var pin);
            foreach(var pair in blueprintButtons)
            {
                var key=pair.Key;
                pair.Value.image.color=editor.Kinds.Contains(key)?(Color)new Color32(43,124,122,255):
                    key==canvasMap.Mode || key==editor.Field || key=="share"?ACCENT:DARK;
            }
            foreach(string key in new[]{"prev","next","drop",MARK_NOTE}) blueprintButtons[key].interactable=marked;
            blueprintButtons["undo"].interactable=editor.Undo!=null;
            markTitle.text=marked?"标记 "+editor.Selected+"  ·  ("+pin["x"]+", "+pin["y"]+")":"暂无标记";
            blueprintButtons["share"].GetComponentInChildren<Label>().text=editor.Shared?"取消分享":"分享给助手";
            blueprintButtons["build"].interactable=buildReady;
            blueprintButtons["build"].image.color=buildReady?ACCENT:DARK;
            blueprintButtons["instant"].interactable=SandboxCommands.Enabled;
            blueprintButtons["instant"].GetComponentInChildren<Label>().text=instantBuild?"沙盒瞬建":"普通施工";
            blueprintButtons["instant"].image.color=instantBuild?ACCENT:DARK;
            blueprintButtons["shortage"].GetComponentInChildren<Label>().text=ShortagePlanning.Enabled?"缺料规划 开":"缺料规划 关";
            blueprintButtons["shortage"].image.color=ShortagePlanning.Enabled?ACCENT:DARK;
            stats.text=sheet.Items.Count+" 条记录   ·   "+canvasMap.Cells.Count+" 格   ·   "+sheet.Marks.Count+" 个标记";
            foreach(var pair in canvasMap.Pins)
                pair.Key.GetComponent<Image>().color=marked && editor.Field==MARK_NOTE &&
                    pair.Value.x==(int)pin["x"] && pair.Value.y==(int)pin["y"] ? ACCENT:(Color)new Color32(23,61,91,255);
        }
        /// <summary>只在编辑后重建预览，不每帧枚举建筑。</summary>
        private void RefreshSheet()
        {
            var sheet=editor.Sheet;
            canvasMap.Cells.Clear();
            foreach(var item in sheet.Items.Values)
                BlueprintSheet.Visit(item,(x,y)=>canvasMap.Cells.Add(new Vector2Int(x,y)));
            foreach(var pin in canvasMap.Pins) Destroy(pin.Key.gameObject);
            canvasMap.Pins.Clear();
            foreach(var p in sheet.Marks)
            {
                int w=p.Key>99?38:28;
                var tag=Box(canvasMap.transform,"Lila.Marker",0,0,w,26,DARK);
                tag.anchorMin=tag.anchorMax=tag.pivot=Vector2.one*0.5f;
                tag.GetComponent<Image>().raycastTarget=false;
                TextAt(tag,p.Key.ToString(),16,0,0,w,26,Color.white,TextAnchor.MiddleCenter);
                canvasMap.Pins.Add(tag,new Vector2Int((int)p.Value["x"],(int)p.Value["y"]));
            }
            canvasMap.Refresh();
            if(!sheet.Marks.ContainsKey(editor.Selected)) editor.Selected=sheet.Marks.Keys.FirstOrDefault();
            updating=true;
            try { titleInput.text=(string)sheet.Notes["title"]; }
            finally { updating=false; }
            ChooseNote(editor.Field==MARK_NOTE && editor.Selected==0?"function":editor.Field);
        }

        /// <summary>先完整校验修改，超过上限时不破坏原有草稿。</summary>
        private void Change(BlueprintSheet changed)
        {
            if(changed.Items.Count+changed.Marks.Count>0) changed.Serialize();
            editor.Shared=false;
            buildReady=false;
            editor.Undo=editor.Sheet;
            editor.Sheet=changed;
            RefreshSheet();
            hint.text="已更新草稿 · 再次框选可补充或删减";
        }

        /// <summary>撤回最近一次选区、标记或导入变更。</summary>
        private void UndoSheet()
        {
            if(editor.Undo==null) return;
            Mode("add");
            editor.Sheet=editor.Undo; editor.Undo=null;
            editor.Shared=false;
            RefreshSheet();
            hint.text="已恢复上一步草稿";
        }

        /// <summary>仅采集当前世界已揭示格。</summary>
        private bool Visible(int x,int y)
        {
            if (x<0 || y<0 || x>=Grid.WidthInCells || y>=Grid.HeightInCells) return false;
            int cell=Grid.XYToCell(x,y);
            return Grid.IsWorldValidCell(cell) && Grid.WorldIdx[cell]==editorWorld && Grid.IsVisible(cell);
        }

        /// <summary>不接触游戏内对象的写接口。</summary>
        private void SelectArea(Vector2Int a,Vector2Int b)
        {
            if(canvasMap.Mode=="locate" || canvasMap.Mode=="import")
            {
                string json=pendingJson??editor.Sheet.Serialize();
                PasteSheet(json,b);
                PreviewBuild();
                return;
            }
            if (canvasMap.Mode=="paste")
            {
                PasteSheet(testBuffer??GUIUtility.systemCopyBuffer,b);
                if(testBuffer==null) PreviewBuild();
                return;
            }
            var sheet=editor.Sheet.Copy();
            if (canvasMap.Mode=="mark")
            {
                if (!Visible(b.x,b.y)) throw new ArgumentException("请在当前世界已揭示格标记");
                int n=sheet.Mark(b.x,b.y);
                editor.Selected=n;
                if (editor.Sheet.Marks.Count!=sheet.Marks.Count) Change(sheet);
                ChooseNote(MARK_NOTE);
                hint.text="已选标记 "+n+"，可在文字栏填写要点";
                return;
            }
            if(editor.Kinds.Count==0) throw new ArgumentException("请至少选中一个图层");
            var lo=Vector2Int.Min(a,b); var hi=Vector2Int.Max(a,b);
            if(canvasMap.Mode=="erase")
            {
                sheet.Erase(lo.x,lo.y,hi.x,hi.y,editor.Kinds);
                Change(sheet); return;
            }
            if((hi.x-lo.x+1L)*(hi.y-lo.y+1)>BlueprintSheet.MAX_ITEMS)
                throw new ArgumentException("一次最多框选 4096 格，请分区补选");
            int skipped=0, count=0;
            for(int y=lo.y;y<=hi.y;y++) for(int x=lo.x;x<=hi.x;x++)
            {
                if(!Visible(x,y)){ skipped++; continue; }
                foreach(var item in BlueprintCapture.Read(Grid.XYToCell(x,y),editor.Kinds))
                {
                    if(editor.Kinds.Contains((string)item["kind"]))
                    {
                        sheet.Add(item,editor.Kinds.Contains("matter"));
                        count++;
                    }
                    else if(sheet.RefreshContents(item)) count++;
                }
            }
            if(count>0) Change(sheet);
            hint.text=(count>0?"已合并，重复项自动更新":"未发现勾选图层的内容")+
                (skipped>0?"，跳过 "+skipped+" 个不可见格":"");
        }

        /// <summary>导入只替换编辑器快照，不执行蓝图内的数据。</summary>
        private void PasteSheet(string json,Vector2Int origin)
        {
            var sheet=BlueprintSheet.Parse(json,origin.x,origin.y);
            foreach(var row in sheet.Items.Values.Concat(sheet.Marks.Values))
                BlueprintSheet.Visit(row,(x,y)=>{
                    if(!Visible(x,y)) throw new ArgumentException("粘贴位置超出当前已揭示区域");
                });
            Change(sheet);
            Mode("add");
            hint.text="已导入为草稿，未对基地施工";
        }

        /// <summary>按唯一文件名保存 UTF-8 文本，标题永不用于路径。</summary>
        private void SaveSheet()
        {
            string name=new BlueprintStore().Save(editor.Sheet);
            hint.text="已存入本地蓝图库 · 跨存档可用\n"+name;
        }

        /// <summary>从 MCP 只能读本世界当前明确分享的草稿。</summary>
        private static JObject ReadShared(JObject args)
        {
            McpInput.Only(args);
            if(!editors.TryGetValue(ClusterManager.Instance.activeWorldId,out var current) || !current.Shared)
                throw new InvalidOperationException("当前世界尚无共享蓝图，请在 MCP 的构建蓝图中分享");
            return current.Sheet.Export();
        }

        /// <summary>退出存档时注销全部草稿。</summary>
        private static void ResetBlueprint() => editors.Clear();

        /// <summary>测试入口仅允许原有的内存编辑与显式测试分享，不能碰私库、施工或系统剪贴板。</summary>
        private static readonly HashSet<string> TestControls=new HashSet<string>(BlueprintSheet.Kinds.Concat(new[]{
            "side","close","add","erase","mark","undo","clear","drop","function","construction","startup","remarks","prev","markNote","next","share"
        }));

        /// <summary>复用真实地图焦点检查、按下、拖动和松开事件。</summary>
        private void TestDrag(JObject args,bool roundtrip)
        {
            int x=McpInput.Int(args,"x",0,Grid.WidthInCells-1), y=McpInput.Int(args,"y",0,Grid.HeightInCells-1);
            int x2=McpInput.Int(args,"x2",0,Grid.WidthInCells-1,x), y2=McpInput.Int(args,"y2",0,Grid.HeightInCells-1,y);
            var data=new PointerEventData(UnityEngine.EventSystems.EventSystem.current) { position=BlueprintCanvas.ScreenPoint(x,y) };
            // 仅向编辑器自身派发事件，拒绝穿过其他 UI 或移到地图外的模拟点击。
            var hits=new List<RaycastResult>();
            UnityEngine.EventSystems.EventSystem.current.RaycastAll(data,hits);
            if(hits.Count==0 || hits[0].gameObject!=canvasMap.gameObject)
                throw new InvalidOperationException("Map is not the top raycast target at this point");
            try
            {
                if(roundtrip)
                {
                    testBuffer="";
                    blueprintButtons["copy"].onClick.Invoke();
                    if(testBuffer.Length==0) throw new InvalidOperationException("Copy failed");
                    blueprintButtons["paste"].onClick.Invoke();
                }
                ExecuteEvents.Execute(canvasMap.gameObject,data,ExecuteEvents.pointerDownHandler);
                data.position=BlueprintCanvas.ScreenPoint(x2,y2);
                ExecuteEvents.Execute(canvasMap.gameObject,data,ExecuteEvents.dragHandler);
                ExecuteEvents.Execute(canvasMap.gameObject,data,ExecuteEvents.pointerUpHandler);
            }
            finally { testBuffer=null; }
        }

        /// <summary>本机已暂停沙盒的 UI 回归。不得由模型调用，不允许通过测试接口读取剪贴板。</summary>
        private static JObject TestBlueprint(JObject args)
        {
            if(!SandboxCommands.Enabled || !SpeedControlScreen.Instance.IsPaused || McpInput.Text(args,"session")!=Mod.Bridge.identity.Session)
                throw new InvalidOperationException("Requires current paused sandbox session");
            McpInput.Only(args,"op","session","key","text","x","y","x2","y2");
            string op=McpInput.Text(args,"op");
            if(op.StartsWith("range",StringComparison.Ordinal)) return TestRange(op,args);
            if(op=="open")
            {
                if(launcher==null) throw new InvalidOperationException("Toolbar not ready");
                launcher.onClick.Invoke();
                window.blueprintLauncher.onClick.Invoke();
            }
            if(window==null || window.canvasMap==null) throw new InvalidOperationException("Open blueprint first");
            var w=window;
            if(w.editorWorld!=ClusterManager.Instance.activeWorldId) throw new InvalidOperationException("World changed");
            if(w.canvasMap.Mode=="range" || w.blueprintDialog!=null || w.editor.LocalDraft || w.pendingJson!=null || w.canvasMap.Mode=="locate")
                throw new InvalidOperationException("Player-only blueprint operation");
            if(op=="click")
            {
                var key=McpInput.Text(args,"key");
                if(!TestControls.Contains(key) || !w.blueprintButtons.TryGetValue(key,out var button) || !button.interactable)
                    throw new ArgumentException("Unknown or unavailable button");
                button.onClick.Invoke();
                if (w.canvasMap==null) return new JObject { ["open"]=false };
            }
            else if(op=="text")
            {
                var field=(string)args["key"]=="title"?w.titleInput:w.noteInput;
                if(args["text"]?.Type!=JTokenType.String || ((string)args["text"]).Length>field.characterLimit)
                    throw new ArgumentException("Invalid input");
                field.text=(string)args["text"];
            }
            else if(op=="import" || op=="drag" || op=="roundtrip")
            {
                int x=McpInput.Int(args,"x",0,Grid.WidthInCells-1), y=McpInput.Int(args,"y",0,Grid.HeightInCells-1);
                if(op=="import") w.PasteSheet((string)args["text"],new Vector2Int(x,y));
                else
                {
                    if(w.canvasMap.Mode=="paste") throw new InvalidOperationException("Clipboard is player-only");
                    w.TestDrag(args,op=="roundtrip");
                }
            }
            else if(op!="open" && op!="state") throw new ArgumentException("Invalid operation");
            return JObject.FromObject(new {open=true,mode=w.canvasMap.Mode, layers=w.editor.Kinds, message=w.hint.text,
                shared=w.editor.Shared, count=w.editor.Sheet.Items.Count, cells=w.canvasMap.Cells.Count, markers=w.editor.Sheet.Marks.Count});
        }
    }
}
