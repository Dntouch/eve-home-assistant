const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
let picture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=", "base64");
let photoURL = "data:image/png;base64," + picture.toString("base64");
const js = fs.readFileSync(process.env.EVE_PANEL_JS || path.join(__dirname,"../frontend/chat-panel.js"));

test("mobile panel uses the HA API, shows queued messages, and allows own direct input", async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:["--no-sandbox"]});
  const requests = [];
  let release, joined;
  const server = http.createServer((req,res)=>{
    const json = x=>res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(x));
    if(req.url==="/panel.js") return res.writeHead(200,{"Content-Type":"application/javascript"}).end(js);
    if(req.url==="/api") {
      let raw="";req.on("data",c=>raw+=c);
      req.on("end",()=>{
        const msg=JSON.parse(raw);
        requests.push(msg);
        if (msg.action==="list") return json({conversations:[{id:"samChat",title:"Meine Recherche"}],busy:true,images_supported:true});
        if (msg.action==="read") return json({messages:[
          {role:"user",content:"Hi EVE!"},
          {role:"assistant",content:"Hi Stefan! 👋 Was kann ich für dich tun?"}
        ],turn:null,busy:true});
        if (msg.action==="send" && msg.turn_id) {
          joined=msg;
          return json({joined:true,turn_id:"self",conversation_id:"samChat",status:"running",version:2});
        }
        if (msg.action==="send") return json({joined:false,turn_id:"self",conversation_id:"samChat",
                                             status:"queued",cancellable:true,version:1,input:msg.text,image_count:msg.images.length});
        if (msg.action==="status" && msg.version===1) {
          release=()=>json({turn_id:"self",conversation_id:"samChat",status:"running",cancellable:true,version:2});
          return;
        }
        if (msg.action==="status") { setTimeout(()=>{if(!res.destroyed)json({turn_id:"self",status:"running",version:2,cancellable:true});},200); return; }
        json({});
      });
      return;
    }
    res.writeHead(200,{"Content-Type":"text/html"}).end(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}</style><script type=module>
      import "/panel.js";
      const pane = document.createElement("eve-agent-chat-panel");
      document.body.append(pane);
      pane.hass={user:{id:"HA_ACCOUNT"},callApi: async (method,path,data)=>{
        if(path!=="eve_agent/chat") throw Error(path);
        const r=await fetch("/api",{method,body:JSON.stringify(data)});return r.json();
      }};
      pane.panel={config:{entry_id:"activeIntegration"}};
    </script>`);
  });
  try {
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto("http://127.0.0.1:"+server.address().port);
    await page.getByText("EVE arbeitet bereits.",{exact:true}).waitFor();
    if (process.env.PREVIEW_FILE) {
      photoURL = await page.evaluate(() => {
        const c = document.createElement("canvas"); c.width=420; c.height=208;
        const x=c.getContext("2d"),sky=x.createLinearGradient(0,0,0,208);
        sky.addColorStop(0,"#153a65"); sky.addColorStop(1,"#e59b79");
        x.fillStyle=sky; x.fillRect(0,0,420,208);
        x.fillStyle="#ffd694"; x.beginPath(); x.arc(323,68,31,0,2*Math.PI); x.fill();
        for(const [color,y,peaks] of [["#355c76",145,[0,75,124,80,219,66,286,113,420,68]],["#224655",172,[0,120,105,73,202,145,295,110,420,117]],["#123243",208,[0,183,120,161,205,185,305,153,420,160]]]){
          x.fillStyle=color; x.beginPath(); x.moveTo(0,y);
          for(let i=0;i<peaks.length;i+=2)x.lineTo(peaks[i],peaks[i+1]);
          x.lineTo(420,y);x.lineTo(420,208);x.lineTo(0,208);x.fill();
        }
        return c.toDataURL("image/png");
      });
      picture=Buffer.from(photoURL.split(",")[1],"base64");
    }
    await page.locator("#attach").click();
    const chooser=page.waitForEvent("filechooser");
    await page.getByRole("button",{name:"Fotos auswählen"}).click();
    await (await chooser).setFiles({name:"foto.png",mimeType:"image/png",buffer:picture});
    await page.locator("#photos img").waitFor();
    assert.equal(await page.locator("#send").isVisible(),true);
    await page.locator("#draft").fill("Was ist auf dem Bild?");
    await page.getByRole("button",{name:"Senden",exact:true}).click();
    await page.locator(".message-meta").filter({hasText:"Vorgemerkt"}).waitFor();
    await page.locator("article.user").filter({hasText:"Was ist auf dem Bild?"}).locator("img").waitFor();
    assert.equal(await page.locator("#typing").isVisible(),false);
    assert.deepEqual(requests.find(x=>x.action==="send").images,[photoURL]);
    assert.equal(await page.locator("#direct").isVisible(),false);
    for(let i=0;!release&&i<100;i++)await new Promise(r=>setTimeout(r,10));
    assert.ok(release);release();
    await page.locator("#typing").waitFor();
    assert.equal(await page.locator("#typing i").first().evaluate(n=>getComputedStyle(n).animationName),"eve-ha-pulse");
    await page.emulateMedia({reducedMotion:"reduce"});
    assert.equal(await page.locator("#typing i").first().evaluate(n=>getComputedStyle(n).animationName),"none");
    await page.emulateMedia({reducedMotion:"no-preference"});
    if (process.env.PREVIEW_FILE) await page.screenshot({path:process.env.PREVIEW_FILE});
    await page.locator("#draft").fill("Nachtrag");
    await page.getByRole("button",{name:"Jetzt senden"}).click();
    await page.locator("article.user").filter({hasText:"Nachtrag"}).waitFor();
    assert.equal(joined.turn_id,"self");
    assert.equal(joined.conversation_id,"samChat");
    assert.ok(requests.every(x=>x.entry_id==="activeIntegration"&&!x.user_id&&!x.token));
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
});

test("composer grows on mobile and desktop, and real browser capture only edits the draft", async () => {
  const scratch = fs.mkdtempSync(path.join(process.env.EVE_TEST_SCRATCH || os.tmpdir(),"eve-test-mic-"));
  const file = path.join(scratch,"signal.wav");
  const rate=48000, samples=rate, wav=Buffer.alloc(44+samples*2);
  wav.write("RIFF",0);wav.writeUInt32LE(wav.length-8,4);wav.write("WAVEfmt ",8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(samples*2,40);
  for(let i=0;i<samples;i++) wav.writeInt16LE(Math.round(10000*Math.sin(i*2*Math.PI*440/rate)),44+i*2);
  fs.writeFileSync(file,wav);
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:["--no-sandbox","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream",
          "--use-file-for-fake-audio-capture="+file]});
  const server = http.createServer((req,res) => {
    if (req.url === "/panel.js") return res.writeHead(200,{"Content-Type":"application/javascript"}).end(js);
    res.writeHead(200,{"Content-Type":"text/html"}).end(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0}</style><script type=module>
      import "/panel.js";
      const pane = document.createElement("eve-agent-chat-panel");
      document.body.append(pane);
      window.requests=[];
      pane.hass={user:{id:"test"},callApi: async (method,path,data)=>{
        window.requests.push(data);
        if(data.action==="list") return {conversations:[],images_supported:true,dictation_supported:true};
        if(data.action==="dictate") return {text:"Hallo EVE, das ist diktiert."};
        throw Error(data.action);
      }};
      pane.panel={config:{entry_id:"test"}};
    </script>`);
  });
  try {
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    for (const width of [390,1440]) {
      const context=await browser.newContext({viewport:{width,height:844},isMobile:width===390,hasTouch:width===390});
      const page=await context.newPage();
      await page.goto("http://127.0.0.1:"+server.address().port);
      const draft=page.locator("#draft"), send=page.locator("#send"), mic=page.locator("#dictate");
      await mic.waitFor();
      assert.equal(await send.isVisible(),false);
      const initial=(await draft.boundingBox()).height;
      await draft.fill("Erste Zeile\nZweite Zeile\nDritte Zeile");
      const grown=await draft.boundingBox();
      assert.ok(grown.height>initial+16);
      assert.ok((await send.boundingBox()).y>=grown.y+grown.height-1);
      await draft.fill("Zeile\n".repeat(90));
      assert.ok(await draft.evaluate(node=>node.scrollHeight>node.clientHeight&&node.clientHeight<=145));
      await draft.fill("   ");
      assert.equal(await send.isVisible(),false);
      assert.equal((await draft.boundingBox()).height,initial);
      if (width===390) {
        await draft.fill("Entwurf:");
        await mic.click();
        await page.getByText("Aufnahme läuft …",{exact:true}).waitFor();
        await page.waitForTimeout(420);
        await page.getByRole("button",{name:"Aufnahme beenden"}).click();
        await page.waitForFunction(()=>document.querySelector("eve-agent-chat-panel").shadowRoot.querySelector("#draft").value==="Entwurf: Hallo EVE, das ist diktiert.");
        const requests=await page.evaluate(()=>window.requests);
        assert.equal(requests.filter(r=>r.action==="send").length,0);
        const pcm=Buffer.from(requests.find(r=>r.action==="dictate").audio,"base64");
        assert.ok(pcm.length>=3200&&pcm.length<32000&&pcm.length%2===0);
        assert.ok(pcm.some(value=>value!==0));
      }
      await context.close();
    }
  } finally{
    await browser.close();
    fs.rmSync(scratch,{recursive:true,force:true});
    if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
});

test("mobile history opens below its title; only verified older empty chats are hidden", async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:["--no-sandbox"]});
  const server = http.createServer((req,res)=>{
    if(req.url==="/panel.js") return res.writeHead(200,{"Content-Type":"application/javascript"}).end(js);
    res.writeHead(200,{"Content-Type":"text/html"}).end(`<meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:0;padding-top:34px}</style><script type=module>
      import "/panel.js";
      const pane = document.createElement("eve-agent-chat-panel");
      document.body.append(pane);
      const conversations = [
        {id:"current",title:"Chat mit Verlauf",message_count:2,created_at:"2026-12-10"},
        {id:"newest",title:"Neuester leerer Chat",message_count:0,created_at:"2026-12-12"},
        {id:"toHide",title:"Alt und leer",message_count:0,created_at:"2026-12-01"},
        {id:"pending",title:"Vorgemerkter Chat",message_count:0,created_at:"2026-12-04"},
        {id:"drafted",title:"Entwurf ohne Nachrichten",message_count:0,created_at:"2026-12-03"},
        {id:"unknown",title:"Zustand nicht bestätigt",message_count:0,created_at:"2026-12-02"},
      ];
      window.requests=[];
      pane._drafts.set("drafted",{text:"Nicht verlieren",photos:[]});
      pane.hass={user:{id:"test"},callApi: async (_method,_path,data)=>{
        window.requests.push(data);
        if(data.action==="list") return {conversations};
        if(data.action==="read") {
          if(data.conversation_id==="unknown") throw Error("offline");
          return {messages:data.conversation_id==="current"?[{role:"assistant",content:"Hallo"}]:[],
            turn:data.conversation_id==="pending"?{status:"queued",turn_id:"q"}:null,busy:false};
        }
        throw Error(data.action);
      }};
      pane.panel={config:{entry_id:"test"}};
    </script>`);
  });
  try {
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    for (const width of [320,390,1440]) {
      const page=await browser.newPage({viewport:{width,height:720},isMobile:width!==1440,hasTouch:width!==1440});
      await page.goto("http://127.0.0.1:"+server.address().port);
      await page.locator("article").filter({hasText:"Hallo"}).waitFor();
      const trigger=page.locator("#historyToggle"),dialog=page.locator("#history");
      const wide=width===1440;
      const list=page.locator(wide?"#desktopChats":"#chats");
      if (wide) {
        assert.equal(await trigger.isVisible(),false);
      } else {
        const anchor=await trigger.boundingBox();
        await trigger.click();
        await dialog.waitFor();
        const popup=await dialog.boundingBox();
        assert.ok(popup.y>=anchor.y+anchor.height&&popup.y<=anchor.y+anchor.height+9);
        assert.ok(popup.x>=0&&popup.x+popup.width<=width&&popup.y+popup.height<=720);
        assert.equal(await trigger.getAttribute("aria-expanded"),"true");
      }
      await list.locator('[data-chat-id="toHide"]').waitFor({state:"detached"});
      for (const id of ["current","newest","pending","drafted","unknown"]) {
        assert.ok(await list.locator('[data-chat-id="'+id+'"]').isVisible());
      }
      if (!wide) {
        await page.keyboard.press("Escape");
        await dialog.waitFor({state:"hidden"});
        await page.waitForFunction(()=>document.querySelector("eve-agent-chat-panel").shadowRoot.querySelector("#historyToggle").getAttribute("aria-expanded")==="false");
        assert.equal(await trigger.evaluate(n=>n.getRootNode().activeElement===n),true);
        await trigger.click();
      }
      await list.getByRole("button",{name:"Entwurf ohne Nachrichten"}).click();
      assert.equal(await page.locator("#draft").inputValue(),"Nicht verlieren");
      const requests=await page.evaluate(()=>window.requests);
      assert.ok(requests.every(x=>["list","read"].includes(x.action)));
      await page.close();
    }
  } finally {
    await browser.close();
    if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  }
});

test("HA document picker sends file-only turn and downloads original bytes", async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:["--no-sandbox"]});
  const requests = [];
  const content = Buffer.from("Dokument mit Umlauten: äöü", "utf8");
  const file = {filename:"Beleg.txt",content:"data:application/octet-stream;base64,"+content.toString("base64")};
  const server = http.createServer((req,res)=>{
    const json = x=>res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(x));
    if(req.url==="/panel.js") return res.writeHead(200,{"Content-Type":"application/javascript"}).end(js);
    if(req.url==="/api") {
      let raw="";req.on("data",c=>raw+=c);
      req.on("end",()=>{
        const msg=JSON.parse(raw); requests.push(msg);
        if(msg.action==="list") return json({conversations:[{id:"chat",title:"Dateitest"}],files_supported:true,images_supported:true});
        if(msg.action==="read") return json({messages:[{role:"user",content:"Alter Beleg",files:[{asset_id:"saved",filename:file.filename,media_type:"text/plain"}]}],turn:null});
        if(msg.action==="send") return json({joined:false,turn_id:"self",conversation_id:"chat",status:"queued",version:1,input:msg.text,file_count:1});
        if(msg.action==="file") return json({...file,media_type:"text/plain"});
        if(msg.action==="status") { setTimeout(()=> {if(!res.destroyed)json({turn_id:"self",status:"running",version:2});},300);return; }
        json({});
      }); return;
    }
    res.writeHead(200,{"Content-Type":"text/html"}).end(`<meta name="viewport" content="width=device-width, initial-scale=1"><script type=module>
      import "/panel.js";
      const pane=document.createElement("eve-agent-chat-panel"); document.body.append(pane);
      pane.hass={user:{id:"HA_ACCOUNT"},callApi: async (method,path,data)=>(await fetch("/api",{method,body:JSON.stringify(data)})).json()};
      pane.panel={config:{entry_id:"activeIntegration"}};
    </script>`);
  });
  try {
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    const page=await browser.newPage({viewport:{width:390,height:844},acceptDownloads:true});
    await page.goto("http://127.0.0.1:"+server.address().port);
    const saved=page.getByRole("button",{name:"↓ Beleg.txt"});
    await saved.waitFor();
    let downloadPromise=page.waitForEvent("download");
    await saved.click();
    let download=await downloadPromise;
    assert.equal(download.suggestedFilename(),file.filename);
    assert.deepEqual(fs.readFileSync(await download.path()),content);
    assert.equal(requests.find(x=>x.action==="file").asset_id,"saved");
    await page.locator("#attach").click();
    const chooser=page.waitForEvent("filechooser");
    await page.getByRole("button",{name:"Dateien auswählen"}).click();
    await (await chooser).setFiles({name:file.filename,mimeType:"text/plain",buffer:content});
    await page.locator(".draft-file").waitFor();
    assert.equal(await page.locator("#send").isVisible(),true);
    await page.getByRole("button",{name:"Senden",exact:true}).click();
    await page.getByText("Vorgemerkt",{exact:false}).waitFor();
    const sent=requests.find(x=>x.action==="send");
    assert.deepEqual(sent.files,[file]);
    assert.equal(sent.text,"");
    assert.equal(await page.locator(".draft-file").count(),0);
    assert.equal(await page.locator("#direct").isVisible(),false);
  } finally { await browser.close(); await new Promise(resolve=>server.close(resolve)); }
});
