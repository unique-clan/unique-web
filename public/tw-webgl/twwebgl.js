/* eslint-disable */
var tw = {
  // Constants
  // Tile flags
  TILEFLAG_VFLIP:		1,
  TILEFLAG_HFLIP:		2,
  TILEFLAG_OPAQUE:	4,
  TILEFLAG_ROTATE:	8,

  LAYERTYPE_INVALID:	0,
  LAYERTYPE_GAME:		1,
  LAYERTYPE_TILES:	2,
  LAYERTYPE_QUADS:	3,

  MAPITEMTYPE_VERSION:	0,
  MAPITEMTYPE_INFO:		1,
  MAPITEMTYPE_IMAGE:		2,
  MAPITEMTYPE_ENVELOPE:	3,
  MAPITEMTYPE_GROUP:		4,
  MAPITEMTYPE_LAYER:		5,
  MAPITEMTYPE_ENVPOINTS:	6,
};

tw.init = function(attrs) {
  tw.canvas = document.getElementById('cnvs');

  // Change background color of canvas to black
  // to avoid white border artefacts
  tw.canvas.style.background = '#000000';

  try {
    tw.gl = tw.canvas.getContext('webgl2', { alpha: false });
  } catch(e) {
    alert('Failed to initialise webgl: \'' + e + '\'');
    return; // Failed to initialize webgl :/
  }

  if (!tw.gl)
  {
    alert('Failed to initialise webgl');
    return;
  }

  // Enable GL_BLEND for transparent textures
  tw.gl.enable(tw.gl.BLEND);
  tw.gl.blendFunc(tw.gl.ONE, tw.gl.ONE_MINUS_SRC_ALPHA);

  // Init shaders
  tw.stdShader = tw.gl.createProgram();

  var fShader = tw.buildShader(tw.fragmentShader, tw.gl.FRAGMENT_SHADER);
  var vShader = tw.buildShader(tw.vertexShader, tw.gl.VERTEX_SHADER);

  if (!fShader || !vShader) {
    alert('Compiling shaders failed');
    return;
  }

  tw.gl.attachShader(tw.stdShader, fShader);
  tw.gl.attachShader(tw.stdShader, vShader);
  tw.gl.linkProgram(tw.stdShader);

  if (!tw.gl.getProgramParameter(tw.stdShader, tw.gl.LINK_STATUS)) {
    alert(tw.gl.getProgramInfoLog(tw.stdShader));
    return;
  }

  tw.gl.useProgram(tw.stdShader);

  // Attribute / uniform references
  // Vertex position attribute
  tw.stdShader.vPosAttr = tw.gl.getAttribLocation(tw.stdShader, 'aPosition');
  tw.gl.enableVertexAttribArray(tw.stdShader.vPosAttr);
  // Vertex color attribute
  tw.stdShader.vVertexColor = tw.gl.getAttribLocation(tw.stdShader, 'aVertexColor');
  // Tex coord attribute
  tw.stdShader.vTexCoordAttr = tw.gl.getAttribLocation(tw.stdShader, 'aTexCoord');
  // Move / projection matrix
  tw.stdShader.pMatUni = tw.gl.getUniformLocation(tw.stdShader, 'uPMatrix');
  tw.stdShader.mvMatUni = tw.gl.getUniformLocation(tw.stdShader, 'uMVMatrix');
  // Texture sampler
  tw.stdShader.uSampler = tw.gl.getUniformLocation(tw.stdShader, 'uSampler');
  tw.stdShader.uTileset = tw.gl.getUniformLocation(tw.stdShader, 'uTileset');
  tw.stdShader.uTiles = tw.gl.getUniformLocation(tw.stdShader, 'uTiles');
  // Frag color mask
  tw.stdShader.uColorMask = tw.gl.getUniformLocation(tw.stdShader, 'uColorMask');
  tw.gl.uniform4fv(tw.stdShader.uColorMask, [1.0, 1.0, 1.0, 1.0]); // Reset
  // Using texture coords
  tw.stdShader.uTexCoord = tw.gl.getUniformLocation(tw.stdShader, 'uTexCoord');
  tw.gl.uniform1i(tw.stdShader.uTexCoord, 0); // Reset
  // Using vertex color
  tw.stdShader.uVertexColor = tw.gl.getUniformLocation(tw.stdShader, 'uVertexColor');
  tw.gl.uniform1i(tw.stdShader.uVertexColor, 0); // Reset

  tw.gl.clearColor(0.0, 0.0, 0.0, 1.0);

  tw.aspect = 1;

  // Matrices
  tw.prjMat = mat4.create();
  tw.mvMat = mat4.create();

  // Temp objects
  tw.tmpMat = mat4.create();
  tw.tmpVec4 = vec4.create();
  tw.tmpBuf = tw.gl.createBuffer();

  // Camera
  tw.cameraPos = [0.0, 0.0];
  tw.cameraZoom = 1.0;

  // Mapscreen
  tw.mapScreen = vec4.create();
  tw.worldView = [1000, 1000];

  tw.screenResize();
  tw.startTime = Date.now();

  tw.mousePressed = false;
  tw.mouseDownPos = [0.0, 0.0];
  tw.mouseLastPos = [0.0, 0.0];
  tw.mouseDownInc = [0.0, 0.0];

  // Mouse events
  $('#cnvs').mousedown(function(e) {
    tw.mousePressed = true;
    tw.mouseDownPos[0] = e.clientX;
    tw.mouseDownPos[1] = e.clientY;

    tw.mouseDownInc[0] = 0;
    tw.mouseDownInc[1] = 0;
  });

  $('#cnvs').mouseup(function(e) {
    tw.mousePressed = false;
  });

  $('#cnvs').mousemove(function(e) {
    if (tw.mousePressed)
    {
      tw.mouseDownInc[0] += tw.mouseLastPos[0]-e.clientX;
      tw.mouseDownInc[1] += tw.mouseLastPos[1]-e.clientY;
    }

    tw.mouseLastPos[0] = e.clientX;
    tw.mouseLastPos[1] = e.clientY;
  });

  $('#cnvs').mousewheel(function(event, delta, deltaX, deltaY) {
    // Change camera zoom on mosewheel
    tw.cameraZoom += deltaY*(tw.cameraZoom/10);
  });

  var me = this;

  if (attrs.mapData) {
    this.map = new tw.Map(attrs.mapData);
    tw.mainLoop();
  } else if(attrs.mapUrl) {
    var req = new XMLHttpRequest();
    req.open('GET', attrs.mapUrl, true);
    req.responseType = 'arraybuffer';

    req.onload = function(evt) {
      me.map = new tw.Map(evt.target.response);
      tw.mainLoop();
    };

    req.send(null);
    console.log(req);
  }
};

// Enable / Disable shader flags
tw.sTexCoords = function(state) {
  if (state)
    tw.gl.enableVertexAttribArray(tw.stdShader.vTexCoordAttr);
  else
    tw.gl.disableVertexAttribArray(tw.stdShader.vTexCoordAttr);

  tw.gl.uniform1i(tw.stdShader.uTexCoord, state);
};

tw.sVertexColor = function(state) {
  if (state)
    tw.gl.enableVertexAttribArray(tw.stdShader.vVertexColor);
  else
    tw.gl.disableVertexAttribArray(tw.stdShader.vVertexColor);

  tw.gl.uniform1i(tw.stdShader.uVertexColor, state);
};


tw.setColorMask = function(rgba) {
  tw.gl.uniform4fv(tw.stdShader.uColorMask, rgba); // Reset
};

tw.setMapScreen = function(topLeftX, topLeftY, bottomRightX, bottomRightY) {
  tw.mapScreen[0] = topLeftX;
  tw.mapScreen[1] = topLeftY;
  tw.mapScreen[2] = bottomRightX;
  tw.mapScreen[3] = bottomRightY;
};

tw.getParams = function() {
  if (location.search === '') return {};
  var o = {}, nvPairs = location.search.substr(1).replace(/\+/g, ' ').split('&');
  nvPairs.forEach( function (pair) {
    var e = pair.indexOf('=');
    var n = decodeURIComponent(e < 0 ? pair : pair.substr(0,e)),
      v = (e < 0 || e + 1 == pair.length)
        ? null :
        decodeURIComponent(pair.substr(e + 1,pair.length - e));
    if (!(n in o))
      o[n] = v;
    else if (o[n] instanceof Array)
      o[n].push(v);
    else
      o[n] = [o[n] , v];
  });

  return o;
};

tw.parseMapGroup = function(groupData) {
  var obj = {};

  var d = new DataView(groupData);
  d.resetReader();

  obj.version = d.uint32();
  obj.offsX = d.int32();
  obj.offsY = d.int32();
  obj.parallaxX = d.int32();
  obj.parallaxY = d.int32();
  obj.startLayer = d.uint32();
  obj.numLayers = d.uint32();
  obj.useClipping = d.uint32();
  obj.clipX = d.int32();
  obj.clipY = d.int32();
  obj.clipW = d.int32();
  obj.clipH = d.int32();

  return obj;
};

tw.parseMapLayer = function(layerData) {
  var obj = {};

  var d = new DataView(layerData);
  d.resetReader();

  obj.version = d.uint32();
  obj.type = d.uint32();
  obj.flags = d.uint32();

  return obj;
};

tw.parseMapLayerQuads = function(layerData) {
  var obj = {};

  var d = new DataView(layerData);
  d.resetReader();

  /*obj.version =*/ d.uint32();
  /*obj.type =*/ d.uint32();
  /*obj.flags =*/ d.uint32();

  obj.version = d.uint32();
  obj.numQuads = d.uint32();
  obj.data = d.int32();
  obj.image = d.int32();

  return obj;
};

tw.parseMapLayerTiles = function(layerData) {
  var obj = {};

  var d = new DataView(layerData);
  d.resetReader();

  /*obj.version =*/ d.uint32();
  /*obj.type =*/ d.uint32();
  /*obj.flags =*/ d.uint32();

  obj.version = d.uint32();
  obj.width = d.int32();
  obj.height = d.int32();
  obj.flags = d.uint32();

  obj.color = [d.uint32()&0xff, d.uint32()&0xff, d.uint32()&0xff, d.uint32()&0xff];

  obj.colorEnv = d.int32();
  obj.colorEnvOffset = d.int32();

  obj.image = d.int32();
  obj.data = d.int32();

  //TODO: name

  // DDNet: the tiles of the front layer are stored separately
  var front = (obj.version >= 3 ? 20 : 17)*4;
  obj.front = layerData.byteLength >= front+4 ? d.getInt32(front, true) : -1;

  return obj;
};

tw.parseLayerQuads = function(layerData, num) {
  var quads = [];

  var d = new DataView(layerData);
  d.resetReader();

  for (var q = 0; q < num; q++) {
    var obj = {};
    quads.push(obj);

    obj.points = [];
    for (var i = 0; i < 5; i++) {
      obj.points.push({x: d.int32(), y: d.int32()});
    }

    obj.colors = [];
    for (var i = 0; i < 4; i++) {
      obj.colors.push({
        r: d.uint32()&0xff,
        g: d.uint32()&0xff,
        b: d.uint32()&0xff,
        a: d.uint32()&0xff
      });
    }

    obj.texCoords= [];
    for (var i = 0; i < 4; i++) {
      obj.texCoords.push({x: d.int32(), y: d.int32()});
    }

    obj.posEnv = d.int32();
    obj.posEnvOffset = d.int32();
    obj.colorEnv = d.int32();
    obj.colorEnvOffset = d.int32();

  }

  return quads;
};

// Teeworlds 0.7 stores repeated tiles once, with their number
tw.unpackTiles = function(tileData, num) {
  if (!tileData || tileData.byteLength >= num*4)
    return tileData;

  var src = new Uint8Array(tileData);
  var dst = new Uint8Array(num*4);
  for (var i = 0, o = 0; i+3 < src.length; i += 4) {
    for (var n = src[i+2]; n >= 0 && o < dst.length; n--, o += 4) {
      dst[o] = src[i];
      dst[o+1] = src[i+1];
    }
  }

  return dst.buffer;
};

tw.parseLayerTiles = function(tileData, num) {

  var tiles = [];
  var d = new DataView(tileData);
  d.resetReader();


  for (var i = 0; i < num; i++) {
    tiles.push({ index: d.uint8(), flags: d.uint8() });

    // skip, reserved
    d.uint8(); d.uint8();
  }

  return tiles;
};

tw.setCameraPos = function(tileData, width, height) {

  var d = new DataView(tileData);
  d.resetReader();


  for (var y = 0; y < height; y++) {
    for (var x = 0; x < width; x++) {
      var index = d.uint8();
      var flags = d.uint8();
      if (index >= 192 && index <= 194) { // ENTITY_SPAWN
        tw.cameraPos = [x*32+16, y*32+16];
        console.log('spawn at '+x+' '+y);
        return;
      }

      // skip, reserved
      d.uint8(); d.uint8();
    }
  }
};


tw.parseMapImage = function(layerData) {
  var obj = {};

  var d = new DataView(layerData);
  d.resetReader();

  obj.version = d.uint32();
  obj.width = d.int32();
  obj.height = d.int32();
  obj.external = d.uint32();
  obj.imageName = d.int32();
  obj.imageData = d.int32();

  return obj;
};

tw.parseEnvelopes = function(dFile) {
  var envelopes = [];
  var envsInfo = dFile.getType(tw.MAPITEMTYPE_ENVELOPE);
  var pointsInfo = dFile.getType(tw.MAPITEMTYPE_ENVPOINTS);
  if (!envsInfo || !pointsInfo || !pointsInfo.num)
    return envelopes;

  var points = dFile.getItem(pointsInfo.start);
  var numInts = points.size/4;
  var envs = [];
  var pointSize = 6;
  for (var i = 0; i < envsInfo.num; i++) {
    var d = new DataView(dFile.getItem(envsInfo.start+i).data);
    envs.push({ start: d.getInt32(8, true), num: d.getInt32(12, true) });
    if (d.getInt32(0, true) >= 3 && numInts%22 == 0)
      pointSize = 22; // Teeworlds 0.7 with bezier curves
  }

  var p = new DataView(points.data);
  for (var i = 0; i < envs.length; i++) {
    var list = [];
    for (var k = envs[i].start; k < envs[i].start+envs[i].num && (k+1)*pointSize <= numInts; k++) {
      var point = [];
      for (var c = 0; c < 6; c++)
        point.push(p.getInt32((k*pointSize+c)*4, true));
      list.push({ time: point[0], curve: point[1], values: point.slice(2) });
    }
    envelopes.push(list);
  }

  return envelopes;
};

tw.getCString = function(buf) {
  var len;

  buf = new Uint8Array(buf);

  for (len = 0; len < buf.byteLength; len++) {
    if (buf[len] == 0)
      break;
  }

  return String.fromCharCode.apply(null, buf.subarray(0, len));
};

tw.Map = function(mapData) {
  this.textures = []; // loaded textures
  this.groups = [];

  this.dataFile =	new TwDataFile('', mapData);
  this.dataFile.parse();

  var dFile = this.dataFile;
  this.envelopes = tw.parseEnvelopes(dFile);

  // map images
  var imgsInfo = dFile.getType(tw.MAPITEMTYPE_IMAGE);
  for (var i = 0; i < imgsInfo.num; i++) {
    var imgItem = dFile.getItem(imgsInfo.start+i);
    var imgInfo = tw.parseMapImage(imgItem.data);
    var imgName = tw.getCString(dFile.getData(imgInfo.imageName));

    if (imgInfo.external) {
      // load external texture
      var url = encodeURIComponent(imgName)+'.png';
      var tex = tw.loadTexture({extern: true, imgUrl: url, name: imgName, imgId: i, width: imgInfo.width, height: imgInfo.height});

      if (tex != undefined)
        this.textures.push(tex);
    } else {

      var imgData = new Uint8Array(dFile.getData(imgInfo.imageData));
      var tex = tw.loadTexture({extern: false, name: imgName, imgId: i, width: imgInfo.width, height: imgInfo.height, pixelBuf: imgData});

      if (tex != undefined)
        this.textures.push(tex);
    }
  }

  // groups, layers, tiles
  var groupsInfo = dFile.getType(tw.MAPITEMTYPE_GROUP);

  for (var g = 0; g < groupsInfo.num; g++) {
    var groupItem = dFile.getItem(groupsInfo.start+g);
    var groupInfo = tw.parseMapGroup(groupItem.data);

    var grp = new tw.Map.Group(this, groupInfo);
    this.groups.push(grp);

    var layersInfo = dFile.getType(tw.MAPITEMTYPE_LAYER);

    for (var l = 0; l < groupInfo.numLayers; l++) {
      var layerItem = dFile.getItem(layersInfo.start+groupInfo.startLayer+l);
      var layerInfo = tw.parseMapLayer(layerItem.data);

      if (layerInfo.type == tw.LAYERTYPE_TILES) {
        var tileLayerInfo = tw.parseMapLayerTiles(layerItem.data);

        var numTiles = tileLayerInfo.width*tileLayerInfo.height;

        if (tileLayerInfo.flags & 1) { // TILESLAYERFLAG_GAME
          var tileData = tw.unpackTiles(dFile.getData(tileLayerInfo.data), numTiles);
          tw.setCameraPos(tileData, tileLayerInfo.width, tileLayerInfo.height);
          grp.addEntities(tileData, tileLayerInfo.width, tileLayerInfo.height);
        } else if (tileLayerInfo.flags & 8) { // TILESLAYERFLAG_FRONT
          var tileData = dFile.getData(tileLayerInfo.front);
          if (tileData)
            grp.addEntities(tileData, tileLayerInfo.width, tileLayerInfo.height);
        }

        if (tileLayerInfo.image == -1 || tileLayerInfo.flags != 0)
          continue;

        var tex = this.getTex(tileLayerInfo.image);

        if (tex == undefined)
          console.log('couldn\'t find texture', tileLayerInfo.image);
        else {
          // load tiles
          var tileData = tw.unpackTiles(dFile.getData(tileLayerInfo.data), numTiles);
          var tiles = tw.parseLayerTiles(tileData, numTiles);
          // add layer
          grp.addTileLayer(tileLayerInfo.width, tileLayerInfo.height, tiles, tileLayerInfo.color, tex, tileLayerInfo.colorEnv, tileLayerInfo.colorEnvOffset);
        }

      } else if(layerInfo.type == tw.LAYERTYPE_QUADS) {
        var quadLayerInfo = tw.parseMapLayerQuads(layerItem.data);

        var quadData = dFile.getData(quadLayerInfo.data);

        var quads = tw.parseLayerQuads(quadData, quadLayerInfo.numQuads);
        var tex = this.getTex(quadLayerInfo.image);
        if (!tex && quadLayerInfo.image != -1)
          continue;

        grp.addQuadLayer(tex, quads);
      }
    }

  }
};

// Values of an envelope at the current time, or undefined if there is none
tw.Map.prototype.evalEnvelope = function(index, offset) {
  var points = this.envelopes[index];
  if (!points || !points.length)
    return undefined;

  var a = points[0], b = a, f = 0;
  var end = points[points.length-1].time;
  if (points.length > 1 && end > 0) {
    var time = (((tw.time+offset)%end)+end)%end;
    var i = 0;
    while (i < points.length-2 && time >= points[i+1].time)
      i++;
    a = points[i];
    b = points[i+1];
    f = Math.min(1, Math.max(0, (time-a.time)/((b.time-a.time) || 1)));
    if (a.curve == 0) f = 0; // step
    else if (a.curve == 2) f = f*f*f; // slow
    else if (a.curve == 3) f = 1-(1-f)*(1-f)*(1-f); // fast
    else if (a.curve >= 4) f = f*f*(3-2*f); // smooth
  }

  return a.values.map(function(v, c) { return (v+(b.values[c]-v)*f)/1024; });
};

tw.Map.prototype.getTex = function(imgId) {
  for (var i = 0; i < this.textures.length; i++) {
    if (this.textures[i].imgId == imgId)
      return this.textures[i];
  }
};

tw.QuadLayer = function(texture, quads, map) {
  this.map = map;
  this.type = tw.LAYERTYPE_QUADS;
  this.texture = texture;
  this.quads = [];

  // vertices buffer for all quads of this layer
  this.vBuf = new Float32Array(quads.length*4*2);
  this.glVertexBuf = tw.gl.createBuffer();
  // vertex color buffer
  this.cBuf = new Float32Array(quads.length*4*4);
  this.glColorBuf = tw.gl.createBuffer();
  // texture coords buffer
  this.tBuf = new Float32Array(quads.length*4*2);
  this.glTexBuf = tw.gl.createBuffer();
  // index buffer
  this.iBuf = new Uint32Array(quads.length*6);
  this.glIndexBuf = tw.gl.createBuffer();

  // Clone quads
  for (var i = 0; i < quads.length; i++)
  {
    this.quads.push(jQuery.extend(true, {}, quads[i]));
  }
};

tw.QuadLayer.prototype.tick = function() {

  // Init buffers
  for (var i = 0; i < this.quads.length; i++) {
    var q = this.quads[i];
    var vertices = [
      q.points[0].x/1024, q.points[0].y/1024,
      q.points[2].x/1024, q.points[2].y/1024,
      q.points[3].x/1024, q.points[3].y/1024,
      q.points[1].x/1024, q.points[1].y/1024
    ];

    // Moved and turned around the pivot
    var pos = this.map && this.map.evalEnvelope(q.posEnv, q.posEnvOffset);
    if (pos) {
      var px = q.points[4].x/1024, py = q.points[4].y/1024;
      var c = Math.cos(pos[2]*Math.PI/180), s = Math.sin(pos[2]*Math.PI/180);
      for (var v = 0; v < 8; v += 2) {
        var x = vertices[v]-px, y = vertices[v+1]-py;
        vertices[v] = px+x*c-y*s+pos[0];
        vertices[v+1] = py+x*s+y*c+pos[1];
      }
    }

    this.vBuf.set(vertices, i*8);
  }

  // Vertex color
  for (var i = 0; i < this.quads.length; i++) {
    var q = this.quads[i];
    var colors = [


      q.colors[0].r/255, q.colors[0].g/255, q.colors[0].b/255, q.colors[0].a/255,
      q.colors[2].r/255, q.colors[2].g/255, q.colors[2].b/255, q.colors[2].a/255,

      q.colors[3].r/255, q.colors[3].g/255, q.colors[3].b/255, q.colors[3].a/255,
      q.colors[1].r/255, q.colors[1].g/255, q.colors[1].b/255, q.colors[1].a/255,

    ];

    var tint = this.map && this.map.evalEnvelope(q.colorEnv, q.colorEnvOffset);
    if (tint) {
      for (var v = 0; v < 16; v++)
        colors[v] *= tint[v%4];
    }

    this.cBuf.set(colors, i*16);
  }

  // Texture coords
  for (var i = 0; i < this.quads.length; i++) {
    var q = this.quads[i];

    var coords = [
      q.texCoords[0].x/1024, q.texCoords[0].y/1024,
      q.texCoords[2].x/1024, q.texCoords[2].y/1024,
      q.texCoords[3].x/1024, q.texCoords[3].y/1024,
      q.texCoords[1].x/1024, q.texCoords[1].y/1024,
    ];

    this.tBuf.set(coords, i*8);
  }

  // Indices
  var t = 0;
  for (var i = 0; i < this.quads.length*4; i+=4) {
    var indices = [
      i, i+1, i+2,
      i, i+2, i+3

    ];

    this.iBuf.set(indices, t*6);
    t++;
  }

  // Build gl buffers
  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.glVertexBuf);
  tw.gl.bufferData(tw.gl.ARRAY_BUFFER, this.vBuf, tw.gl.STATIC_DRAW);

  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.glColorBuf);
  tw.gl.bufferData(tw.gl.ARRAY_BUFFER, this.cBuf, tw.gl.STATIC_DRAW);

  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.glTexBuf);
  tw.gl.bufferData(tw.gl.ARRAY_BUFFER, this.tBuf, tw.gl.STATIC_DRAW);

  tw.gl.bindBuffer(tw.gl.ELEMENT_ARRAY_BUFFER, this.glIndexBuf);
  tw.gl.bufferData(tw.gl.ELEMENT_ARRAY_BUFFER, this.iBuf, tw.gl.STATIC_DRAW);
};

tw.renderLine = function(x1, y1, x2, y2) {
  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, tw.tmpBuf);
  tw.gl.bufferData(tw.gl.ARRAY_BUFFER, new Float32Array([x1, y1, x2, y2]), tw.gl.STATIC_DRAW);
  tw.gl.vertexAttribPointer(tw.stdShader.vPosAttr, 2, tw.gl.FLOAT, false, 0, 0);
  tw.gl.drawArrays(tw.gl.LINES, 0, 2);
};

tw.QuadLayer.prototype.render = function() {

  if (this.texture == undefined)
    tw.sTexCoords(0); //textureless quad
  else if (!this.texture.loaded)
    return; // texture not loaded
  else {
    tw.sTexCoords(1);
    tw.bindTexture(this.texture);
  }

  // Enable vertex colors
  tw.sVertexColor(1);

  tw.setMatUniforms();

  tw.setColorMask([1.0, 1.0, 1.0, 1.0]);

  // Set attributes
  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.glVertexBuf);
  tw.gl.vertexAttribPointer(tw.stdShader.vPosAttr, 2, tw.gl.FLOAT, false, 0, 0);

  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.glColorBuf);
  tw.gl.vertexAttribPointer(tw.stdShader.vVertexColor, 4, tw.gl.FLOAT, false, 0, 0);

  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.glTexBuf);
  tw.gl.vertexAttribPointer(tw.stdShader.vTexCoordAttr, 2, tw.gl.FLOAT, false, 0, 0);

  tw.gl.bindBuffer(tw.gl.ELEMENT_ARRAY_BUFFER, this.glIndexBuf);
  tw.gl.drawElements(tw.gl.TRIANGLES, this.quads.length*6, tw.gl.UNSIGNED_INT, 0);

  // keep textures disabled by default
  tw.sTexCoords(0);
};

tw.Map.Group = function(map, info) {
  this.paraX = info.parallaxX;
  this.paraY = info.parallaxY;
  this.offsX = info.offsX;
  this.offsY = info.offsY;
  this.map = map;
  this.clip = info.version >= 2 && info.useClipping ? [info.clipX, info.clipY, info.clipW, info.clipH] : null;
  this.layers = [];
};

tw.Map.Group.prototype.addQuadLayer = function(texture, quads) {
  this.layers.push(new tw.QuadLayer(texture, quads, this.map));
};

tw.Map.Group.prototype.addTileLayer = function(width, height, tiles, color, texture, colorEnv, colorEnvOffset) {
  var newLayer = new tw.TileLayer(width, height, tiles, color, this);
  newLayer.texture = texture;
  newLayer.colorEnv = colorEnv;
  newLayer.colorEnvOffset = colorEnvOffset;
  this.layers.push(newLayer);
};

// Flags, hearts, shields and weapons: position in game.png (32x16 parts) and size
tw.ENTITIES = {
  195: { name: 'flag', uv: [16, 8, 4, 8], w: 42, h: 84, flag: true }, // red
  196: { name: 'flag', uv: [12, 8, 4, 8], w: 42, h: 84, flag: true }, // blue
  197: { name: 'shield', uv: [12, 2, 2, 2], size: 64 },
  198: { name: 'heart', uv: [10, 2, 2, 2], size: 64 },
  199: { name: 'shotgun', uv: [2, 6, 8, 2], size: 96 },
  200: { name: 'grenade', uv: [2, 8, 7, 2], size: 96 },
  201: { name: 'ninja', uv: [2, 10, 8, 2], size: 96 },
  202: { name: 'laser', uv: [2, 12, 7, 3], size: 92 },
};

tw.Map.Group.prototype.addEntities = function(tileData, width, height) {
  var tiles = new Uint8Array(tileData);
  var white = { r: 255, g: 255, b: 255, a: 255 };
  var hidden = String(tw.getParams().hide || '').split(',');
  var quads = [];

  for (var i = 0; i < width*height; i++) {
    var e = tw.ENTITIES[tiles[i*4]];
    if (!e || hidden.indexOf(e.name) >= 0)
      continue;

    var u0 = e.uv[0]*32, v0 = e.uv[1]*64, u1 = u0+e.uv[2]*32, v1 = v0+e.uv[3]*64;
    var scale = e.size / Math.sqrt(e.uv[2]*e.uv[2]+e.uv[3]*e.uv[3]);
    quads.push({
      x: i%width*32+16,
      y: Math.floor(i/width)*32+16 - (e.flag ? 31.5 : 0),
      w: e.w || e.uv[2]*scale,
      h: e.h || e.uv[3]*scale,
      flag: e.flag,
      points: [{}, {}, {}, {}],
      colors: [white, white, white, white],
      texCoords: [{ x: u0, y: v0 }, { x: u1, y: v0 }, { x: u0, y: v1 }, { x: u1, y: v1 }]
    });
  }

  if (!quads.length)
    return;

  tw.gameTexture = tw.gameTexture || tw.loadTexture({ extern: true, imgUrl: 'game.png', name: 'game', width: 1024, height: 512 });
  var layer = new tw.QuadLayer(tw.gameTexture, quads);

  layer.tick = function() {
    for (var i = 0; i < this.quads.length; i++) {
      var q = this.quads[i];
      var swing = Date.now()/1000*2 + (q.x+q.y)/32;
      var x = q.x + (q.flag ? 0 : Math.cos(swing)*2.5);
      var y = q.y + (q.flag ? 0 : Math.sin(swing)*2.5);
      for (var p = 0; p < 4; p++) {
        q.points[p].x = (x + (p&1 ? q.w : -q.w)/2)*1024;
        q.points[p].y = (y + (p&2 ? q.h : -q.h)/2)*1024;
      }
    }
    tw.QuadLayer.prototype.tick.call(this);
  };

  this.layers.push(layer);
};

tw.Map.Group.prototype.tick = function() {
  for (var i = 0; i < this.layers.length; i++)
    this.layers[i].tick();
};

tw.Map.Group.prototype.initMapScreen = function() {
  var cx = tw.cameraPos[0]*(this.paraX/100);
  var cy = tw.cameraPos[1]*(this.paraY/100);

  // Far away groups are zoomed less
  var amount = Math.min(100, Math.max(0, this.paraX, this.paraY))/100;
  var zoom = amount*(1/tw.cameraZoom-1)+1;
  var width = tw.worldView[0]*zoom;
  var height = tw.worldView[1]*zoom;

  var p1 = this.offsX+cx-width/2;
  var p2 = this.offsY+cy-height/2;
  var p3 = p1 + width;
  var p4 = p2 + height;

  tw.setMapScreen(p1, p2, p3, p4);
};

tw.initPrjMat = function() {
  // Init projection matrix
  mat4.ortho(tw.prjMat, tw.mapScreen[0], tw.mapScreen[2], tw.mapScreen[3], tw.mapScreen[1], 1, -1);
  tw.setMatUniforms();
};

tw.Map.Group.prototype.render = function() {

  this.initMapScreen();
  tw.initPrjMat();

  if (this.clip) {
    var scaleX = tw.canvas.width/tw.worldView[0]*tw.cameraZoom;
    var scaleY = tw.canvas.height/tw.worldView[1]*tw.cameraZoom;
    var x0 = Math.round((this.clip[0]-tw.cameraPos[0])*scaleX+tw.canvas.width/2);
    var y0 = Math.round((this.clip[1]-tw.cameraPos[1])*scaleY+tw.canvas.height/2);
    var x1 = Math.round((this.clip[0]+this.clip[2]-tw.cameraPos[0])*scaleX+tw.canvas.width/2);
    var y1 = Math.round((this.clip[1]+this.clip[3]-tw.cameraPos[1])*scaleY+tw.canvas.height/2);
    x0 = Math.min(tw.canvas.width, Math.max(0, x0));
    y0 = Math.min(tw.canvas.height, Math.max(0, y0));
    x1 = Math.min(tw.canvas.width, Math.max(x0, x1));
    y1 = Math.min(tw.canvas.height, Math.max(y0, y1));
    tw.gl.enable(tw.gl.SCISSOR_TEST);
    tw.gl.scissor(x0, tw.canvas.height-y1, x1-x0, y1-y0);
  }

  for (var i = 0; i < this.layers.length; i++)
    this.layers[i].render();

  tw.gl.disable(tw.gl.SCISSOR_TEST);
};

tw.Map.prototype.tick = function() {
  for (var i = 0; i < this.groups.length; i++)
    this.groups[i].tick();
};

// test function
tw.buildImage = function(width, height, buf) {
  var cnvs = document.createElement('canvas');

  var ctx = cnvs.getContext('2d');



  var imgData = ctx.createImageData(width, height);


  var len = width*height;
  for (var i = 0; i < len*4; i++) {
    imgData.data[i] = buf[i];
  }

  cnvs.width = width;
  cnvs.height = height;


  ctx.putImageData(imgData, 0, 0);

  // export as png
  var img = new Image();
  img.src = cnvs.toDataURL();
  return img;
};

tw.Map.prototype.render = function() {
  // Render all groups
  for (var i = 0; i < this.groups.length; i++)
    this.groups[i].render();

};

tw.loadTexture = function(attrs) {
  var tex = { name: attrs.name, imgId: attrs.imgId, width: attrs.width, height: attrs.height, loaded: false };

  if (attrs.extern) {
    // load texture from image url
    tex.image = new Image();
    tex.image.onload = function() {
      tex.width = tex.image.naturalWidth;
      tex.height = tex.image.naturalHeight;
      tex.pixels = tw.getPixels(tex.image, tex.width, tex.height);
      tex.loaded = true;
    };
    tex.image.onerror = function() {
      console.log('couldn\'t load', attrs.imgUrl);
    };
    tex.image.src = attrs.imgUrl;
  } else {
    // load texture from pixelbuffer
    var numPixels = attrs.width*attrs.height;
    tex.pixels = attrs.pixelBuf;
    if (tex.pixels.length == numPixels*3) { // without transparency
      tex.pixels = new Uint8Array(numPixels*4);
      for (var i = 0; i < numPixels; i++) {
        tex.pixels.set(attrs.pixelBuf.subarray(i*3, i*3+3), i*4);
        tex.pixels[i*4+3] = 255;
      }
    }

    if (!numPixels || tex.pixels.length != numPixels*4)
      console.log('invalid tex size', attrs.name, 'size', tex.pixels.length);
    else
      tex.loaded = true;
  }

  return tex;
};

tw.getPixels = function(image, width, height) {
  var cnvs = document.createElement('canvas');
  cnvs.width = width;
  cnvs.height = height;
  var ctx = cnvs.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, width, height);
  return new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
};

tw.setTexFilter = function(target, wrap) {
  var gl = tw.gl;
  gl.generateMipmap(target);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrap);
};

tw.bindTexture = function(tex) {
  var gl = tw.gl;
  gl.activeTexture(gl.TEXTURE0);
  if (tex.glTex) {
    gl.bindTexture(gl.TEXTURE_2D, tex.glTex);
    return;
  }

  tex.glTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex.glTex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tex.width, tex.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, tex.pixels);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  tw.setTexFilter(gl.TEXTURE_2D, gl.REPEAT);
};

// Every tile of the image gets its own layer, so that neighbours don't show at the borders
tw.bindTileset = function(tex) {
  var gl = tw.gl;
  gl.activeTexture(gl.TEXTURE1);
  if (tex.glTileset) {
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex.glTileset);
    return;
  }

  var width = tex.width, height = tex.height, pixels = tex.pixels;
  if (width%16 || height%16) {
    var cnvs = document.createElement('canvas');
    cnvs.width = width;
    cnvs.height = height;
    cnvs.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
    width = height = 1024;
    pixels = tw.getPixels(cnvs, width, height);
  }

  var w = width/16, h = height/16;
  var tiles = new Uint8Array(width*height*4);
  for (var i = 0; i < 256; i++) {
    for (var y = 0; y < h; y++) {
      var from = ((Math.floor(i/16)*h+y)*width + i%16*w)*4;
      tiles.set(pixels.subarray(from, from+w*4), (i*h+y)*w*4);
    }
  }

  // WebGL can't do this for tilesets
  for (var i = 0; i < tiles.length; i += 4) {
    for (var c = 0; c < 3; c++)
      tiles[i+c] = tiles[i+c]*tiles[i+3]/255;
  }

  tex.glTileset = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex.glTileset);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA, w, h, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, tiles);
  tw.setTexFilter(gl.TEXTURE_2D_ARRAY, gl.CLAMP_TO_EDGE);
};

window.requestAnimFrame = (function() {
  if	(window.requestAnimationFrame)
    return window.requestAnimationFrame;
  if (window.webkit && window.webkit.RequestAnimationFrame)
    return window.webkit.RequestAnimationFrame;
  if (window.mozRequestAnimationFrame)
    return window.mozRequestAnimationFrame;

  return function(cb) {
    window.setTimeout(cb, 1000/60);
  };
})();

tw.buildShader = function(str, type) {
  var shader = tw.gl.createShader(type);
  tw.gl.shaderSource(shader, str);
  tw.gl.compileShader(shader);

  if (!tw.gl.getShaderParameter(shader, tw.gl.COMPILE_STATUS)) {
    console.log(tw.gl.getShaderInfoLog(shader));
    return null;
  }

  return shader;
};

tw.mainLoop = function() {
  // Transform mouse coords to world coords
  tw.mouseDownInc[0] = tw.mouseDownInc[0]/tw.canvas.width*tw.worldView[0] / tw.cameraZoom;
  tw.mouseDownInc[1] = tw.mouseDownInc[1]/tw.canvas.height*tw.worldView[1] / tw.cameraZoom;

  // Move camera
  tw.cameraPos[0] += tw.mouseDownInc[0];
  tw.cameraPos[1] += tw.mouseDownInc[1];

  tw.mouseDownInc[0] = 0;
  tw.mouseDownInc[1] = 0;

  tw.render();

  requestAnimFrame(tw.mainLoop);
};

tw.setMatUniforms = function() {
  tw.gl.uniformMatrix4fv(tw.stdShader.pMatUni, false, tw.prjMat);
  tw.gl.uniformMatrix4fv(tw.stdShader.mvMatUni, false, tw.mvMat);
};

tw.screenResize = function() {
  if (tw.canvas.width != window.innerWidth || tw.canvas.height != window.innerHeight) {
    tw.canvas.width = window.innerWidth;
    tw.canvas.height = window.innerHeight;
  }

  tw.aspect = tw.canvas.width / tw.canvas.height;

  // As much of the map as the game shows
  var height = Math.sqrt(1150000/tw.aspect);
  var width = Math.min(1500, height*tw.aspect);
  height = Math.min(1050, width/tw.aspect);
  tw.worldView = [height*tw.aspect, height];
};

tw.render = function() {
  var gl = tw.gl;

  tw.screenResize();

  // Set viewport
  tw.gl.viewportWidth = tw.canvas.width;
  tw.gl.viewportHeight = tw.canvas.height;

  gl.viewport(0, 0, gl.viewportWidth, gl.viewportHeight);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // reset matrices
  mat4.identity(tw.mvMat);
  mat4.identity(tw.prjMat);

  // enable texture 0
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform1i(tw.stdShader.uSampler, 0);
  gl.uniform1i(tw.stdShader.uTileset, 1);

  tw.time = Date.now()-tw.startTime;

  this.map.tick();
  this.map.render();
};

tw.TileLayer = function(width, height, tiles, color, group) {
  this.type = tw.LAYERTYPE_TILES;
  this.width = width;
  this.height = height;
  this.tiles = tiles;
  this.numTiles = this.renderTileNum();

  this.color = new Float32Array([color[0]/255, color[1]/255, color[2]/255, color[3]/255]);
  this.vertexFloatArray = new Float32Array(this.numTiles*12);
  this.texCoordFloatArray = new Float32Array(this.numTiles*18);
  this.vertexBuf = undefined;
  this.texCoordBuf = undefined;
  this.tileSize = 32;
  this.needInit = true;
  this.group = group;
};

// get the number of tiles that will be rendered
tw.TileLayer.prototype.renderTileNum = function() {
  var num = 0;
  for (var i = 0; i < this.tiles.length; i++) {
    if (this.tiles[i].index != 0)
      num++;
  }

  return num;
};

tw.TileLayer.prototype.tick = function() {
  if (this.needInit)
  {
    this.needInit = false;
    this.initBuffers();
  }
};

tw.TileLayer.prototype.setTileXY = function(x, y, index, flags) {
  var t = this.tiles[y*this.width+x];

  t.index = index;
  t.flags = flags;
};

tw.TileLayer.prototype.setTile = function(i, index, flags) {
  var t = this.tiles[i];

  t.index = index;
  t.flags = flags;
};

tw.setArray = function(dstArray, offset, newArray) {
  for (var i = 0; i < newArray.length; i++) {
    dstArray[offset+i] = newArray[i];
  }
};

// Corners and number of a tile, for its two triangles
tw.TileLayer.prototype.tileTexCoords = function(index, flags) {
  var tmp;
  var x0 = 0, x1 = 1, x2 = 1, x3 = 0;
  var y0 = 0, y1 = 1, y2 = 1, y3 = 0;

  // Handle tile flags
  if (flags & tw.TILEFLAG_HFLIP)
  {
    y0 = y2;
    y2 = y3;
    y3 = y0;
    y1 = y2;

  }

  if (flags & tw.TILEFLAG_VFLIP)
  {
    x0 = x1;
    x2 = x3;
    x3 = x0;
    x1 = x2;
  }

  if (flags & tw.TILEFLAG_ROTATE)
  {
    tmp = y0;
    y0 = y1;
    y1 = y2;
    y2 = y3;
    y3 = tmp;

    tmp = x0;
    x0 = x3;
    x3 = x1;
    x1 = x2;
    x2 = tmp;
  }

  return [
    x0, y0, index,
    x3, y1, index,
    x1, y2, index,
    x0, y0, index,
    x1, y2, index,
    x2, y3, index
  ];
};

// Build vertices and init gl buffers
tw.TileLayer.prototype.initBuffers = function() {
  var x, y, t;

  var vertices;

  t = 0;

  // Vertices and texture coordinates
  for (y = 0; y < this.height; y++)
  {
    for (x = 0; x < this.width; x++)
    {
      var curTile = this.tiles[y*this.width+x];
      var index = curTile.index;

      // skip tiles with index 0
      if (index == 0)
        continue;

      vertices = [
        x, y,
        x, y+1.0,
        x+1.0, y+1.0,
        x, y,
        x+1.0, y+1.0,
        x+1.0, y
      ];

      this.vertexFloatArray.set(vertices, t*12);

      var texCoords = this.tileTexCoords(index, curTile.flags);

      this.texCoordFloatArray.set(texCoords, t*18);

      t++;
    }
  }


  // Init gl buffers
  if (this.vertexBuf == undefined)
  {
    this.vertexBuf = tw.gl.createBuffer();
    this.texCoordBuf = tw.gl.createBuffer();
  }

  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.vertexBuf);
  tw.gl.bufferData(tw.gl.ARRAY_BUFFER, this.vertexFloatArray, tw.gl.STATIC_DRAW);

  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.texCoordBuf);
  tw.gl.bufferData(tw.gl.ARRAY_BUFFER, this.texCoordFloatArray, tw.gl.STATIC_DRAW);
};

tw.TileLayer.prototype.render = function() {

  if (!this.texture.loaded)
    return; // we can't render without texture

  // Enable texture
  tw.sTexCoords(1);
  tw.bindTileset(this.texture);
  tw.gl.uniform1i(tw.stdShader.uTiles, 1);

  // Vertex colors are not needed
  tw.sVertexColor(0);

  // MapTile resize
  mat4.copy(tw.tmpMat, tw.mvMat);
  mat4.scale(tw.mvMat, tw.mvMat, [32, 32, 0.0]);
  tw.setMatUniforms();

  // Set color mask
  vec4.set(tw.tmpVec4, this.color[0], this.color[1], this.color[2], this.color[3]);
  var tint = this.group.map.evalEnvelope(this.colorEnv, this.colorEnvOffset);
  if (tint)
    vec4.multiply(tw.tmpVec4, tw.tmpVec4, tint);
  tw.setColorMask(tw.tmpVec4);

  // Vertex attribute
  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.vertexBuf);
  tw.gl.vertexAttribPointer(tw.stdShader.vPosAttr, 2, tw.gl.FLOAT, false, 0, 0);
  // Texture coord attribute
  tw.gl.bindBuffer(tw.gl.ARRAY_BUFFER, this.texCoordBuf);
  tw.gl.vertexAttribPointer(tw.stdShader.vTexCoordAttr, 3, tw.gl.FLOAT, false, 0, 0);
  tw.gl.drawArrays(tw.gl.TRIANGLES, 0, this.numTiles * 6);

  tw.gl.uniform1i(tw.stdShader.uTiles, 0);

  // Get old mvMat
  mat4.copy(tw.mvMat, tw.tmpMat);

  // keep textures disabled by default
  tw.sTexCoords(0);
};

tw.vertexShader = `#version 300 es
  in vec2 aPosition;
  in vec4 aVertexColor;
  in vec3 aTexCoord;
  uniform mat4 uPMatrix;
  uniform mat4 uMVMatrix;
  out vec3 vTexCoord;
  out vec4 vColor;

  void main(void)
  {
    gl_Position = uPMatrix * uMVMatrix * vec4(aPosition, 0.0, 1.0);
    vTexCoord = aTexCoord;
    vColor = aVertexColor;
  }
`;

tw.fragmentShader = `#version 300 es
  precision highp float;
  precision mediump sampler2DArray;

  in vec3 vTexCoord;
  in vec4 vColor;
  uniform sampler2D uSampler;
  uniform sampler2DArray uTileset;
  uniform vec4 uColorMask;
  uniform bool uTexCoord;
  uniform bool uTiles;
  uniform bool uVertexColor;
  out vec4 fragColor;

  void main(void)
  {
    vec4 color = uColorMask;
    if (uVertexColor)
      color *= vColor;
    color.rgb *= color.a;
    if (uTiles)
      color *= texture(uTileset, vTexCoord);
    else if (uTexCoord)
      color *= texture(uSampler, vTexCoord.xy);
    fragColor = color;
  }
`;
