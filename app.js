(function(){
'use strict';
// Website Version: 2026.12.27.12
var APP_VERSION='2026.12.27.12';
var MAX_SEATS=4, SPEED_MS=8.33; // 30 km/h
var DEMO_CARD_BALANCE_SEN=2000, PAYMENT_TIMEOUT_MS=8000;
var $=function(s,r){return (r||document).querySelector(s)};
var $$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};
var rm=function(n){return 'RM'+n.toFixed(2)};

var S={
  stops:[
    {id:'miit',name:'UniKL MIIT, Jalan Sultan Ismail',short:'MIIT',lat:3.1593343,lon:101.7013095},
    {id:'ha',name:'Residensi RAH',short:'Residensi RAH',lat:3.16097,lon:101.70482},
    {id:'hb',name:'Jalan Tandok',short:'Jalan Tandok',lat:3.12451,lon:101.67333},
    {id:'hc',name:'Jalan Pantai Endah',short:'Jalan Pantai Endah',lat:3.11979,lon:101.66522}
  ],
  online:false, src:'sim', speed:8,
  taxi:{lat:3.1600,lon:101.7025}, pax:null,
  trip:null, remainingM:0, moving:false,
  ledger:[], payTab:'card', wallet:'TnG eWallet', failNext:false, paymentAttempt:null
};
var STOP_BY=function(id){return S.stops.filter(function(s){return s.id===id})[0]};

/* ---------- geometry, routing, fares ---------- */
function hav(a,b){
  var t=function(x){return x*Math.PI/180}, dLat=t(b.lat-a.lat), dLon=t(b.lon-a.lon);
  var h=Math.pow(Math.sin(dLat/2),2)+Math.cos(t(a.lat))*Math.cos(t(b.lat))*Math.pow(Math.sin(dLon/2),2);
  return 2*6371*Math.asin(Math.sqrt(h));
}
function lineLen(pts){var m=0;for(var i=1;i<pts.length;i++)m+=hav(pts[i-1],pts[i]);return m}
function nearestRouteSegment(points,position){
  var scale=Math.cos(position.lat*Math.PI/180), best={nextIndex:1,distanceM:Infinity};
  for(var i=1;i<points.length;i++){
    var a=points[i-1], b=points[i];
    var dx=(b.lon-a.lon)*scale, dy=b.lat-a.lat, lengthSquared=dx*dx+dy*dy;
    var x=(position.lon-a.lon)*scale, y=position.lat-a.lat;
    var fraction=lengthSquared?Math.max(0,Math.min(1,(x*dx+y*dy)/lengthSquared)):0;
    var distanceM=hav(position,{lat:a.lat+fraction*(b.lat-a.lat),lon:a.lon+fraction*(b.lon-a.lon)})*1000;
    if(distanceM<best.distanceM)best={nextIndex:i,distanceM:distanceM};
  }
  return best;
}
var pathCache={};
var key=function(a,b){return a.lat.toFixed(5)+','+a.lon.toFixed(5)+'>'+b.lat.toFixed(5)+','+b.lon.toFixed(5)};
function fetchOSRM(a,b){
  var ctrl=new AbortController(), t=setTimeout(function(){ctrl.abort()},3000);
  var url='https://router.project-osrm.org/route/v1/driving/'+a.lon+','+a.lat+';'+b.lon+','+b.lat+'?overview=full&geometries=geojson';
  return fetch(url,{signal:ctrl.signal}).then(function(r){if(!r.ok)throw 0;return r.json()}).then(function(j){
    var rt=j.routes&&j.routes[0]; if(!rt)throw 0;
    return {pts:rt.geometry.coordinates.map(function(c){return {lat:c[1],lon:c[0]}}),km:rt.distance/1000,routed:true};
  }).catch(function(){return null}).then(function(v){clearTimeout(t);return v});
}
function getPath(a,b){
  var k=key(a,b);
  if(!pathCache[k]){
    pathCache[k]=fetchOSRM(a,b).then(function(r){
      if(r)return r;
      return {pts:[{lat:a.lat,lon:a.lon},{lat:b.lat,lon:b.lon}],km:hav(a,b)*1.3,routed:false};
    });
  }
  return pathCache[k];
}
// Symmetric fare distances from the project report. OSRM draws the routes.
var reportFares={
  'ha:miit':{km:1.1,perSeat:2.40},
  'hb:miit':{km:6.9,perSeat:7.00},
  'hc:miit':{km:9.2,perSeat:8.85},
  'ha:hb':{km:7.2,perSeat:7.30},
  'ha:hc':{km:9.5,perSeat:9.10},
  'hb:hc':{km:2.6,perSeat:3.60}
};
function fareBetween(a,b){return reportFares[[a.id,b.id].sort().join(':')]}

/* ---------- sound ---------- */
var actx=null;
function beep(ok){
  try{
    actx=actx||new (window.AudioContext||window.webkitAudioContext)();
    var o=actx.createOscillator(), g=actx.createGain();
    o.frequency.value=ok?880:220; o.type='sine'; g.gain.value=.08;
    o.connect(g);g.connect(actx.destination);o.start();o.stop(actx.currentTime+(ok?.15:.35));
  }catch(e){}
}

/* ---------- maps ---------- */
var views={}, activeRoute=null;
var OFF_ROUTE_METERS=60, REROUTE_INTERVAL_MS=8000;
var TAXI_SVG='<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M5 11l1.6-4.2A2 2 0 0 1 8.5 5.5h7a2 2 0 0 1 1.9 1.3L19 11h.5A1.5 1.5 0 0 1 21 12.5V17h-2v1.5a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1V17H8v1.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V17H3v-4.5A1.5 1.5 0 0 1 4.5 11zm3.1-3-1 3h9.8l-1-3z"/></svg>';
function stopName(stop){return stop.id==='miit'?'UniKL MIIT':stop.name}
function ensureView(name,elId){
  var el=$(elId), existing=views[name];
  if(existing){
    setTimeout(function(){fitMap(existing)},30);
    return;
  }
  if(typeof L==='undefined'){el.innerHTML='<p class="empty">The map library did not load. Check your connection and reload.</p>';return}
  var map=L.map(el,{zoomControl:false,zoomSnap:.25}).setView([3.158,101.703],15);
  L.control.zoom({position:'topright'}).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'}).addTo(map);
  var v={map:map,el:el,stops:L.layerGroup().addTo(map),route:L.layerGroup().addTo(map)};
  v.taxi=L.marker([S.taxi.lat,S.taxi.lon],{icon:L.divIcon({className:'',html:'<span class="pin-taxi">'+TAXI_SVG+'</span>',iconSize:[32,32],iconAnchor:[16,16]}),zIndexOffset:500,interactive:false,keyboard:false}).addTo(map);
  v.pax=L.marker([S.pax.lat,S.pax.lon],{icon:L.divIcon({className:'',html:'<span class="pin-pax"></span>',iconSize:[16,16],iconAnchor:[8,8]}),zIndexOffset:400,interactive:false,keyboard:false}).addTo(map);
  views[name]=v;
  refreshMapSelection();
  if(typeof ResizeObserver!=='undefined'){
    v.resizeObserver=new ResizeObserver(function(){fitMap(v)});
    v.resizeObserver.observe(el);
  }
  setTimeout(function(){fitMap(v)},50);
}
function addMapStop(v,stop,caption){
  var label=document.createElement('div');
  var type=document.createElement('span');
  var name=document.createElement('strong');
  type.textContent=caption;
  name.textContent=stopName(stop);
  label.appendChild(type);
  label.appendChild(name);
  L.circleMarker([stop.lat,stop.lon],{radius:7,className:'stop-dot',interactive:false})
    .bindTooltip(label,{className:'stop-label',permanent:true,direction:'top',offset:[0,-9]}).addTo(v.stops);
}
function refreshMapSelection(){
  if(!Object.keys(views).length)return;
  var q=S.trip||sel();
  if(!q.from||!q.to)return;
  var pair=q.from.id+'>'+q.to.id;
  Object.values(views).forEach(function(v){
    if(v.pair===pair)return;
    v.pair=pair;
    v.endpoints=[q.from,q.to];
    v.preview=null;
    v.stops.clearLayers();
    addMapStop(v,q.from,'Pickup');
    if(q.from.id!==q.to.id)addMapStop(v,q.to,'Drop-off');
    drawMapRoutes(v);
    fitMap(v);
    if(q.from.id===q.to.id)return;
    getPath(q.from,q.to).then(function(path){
      if(v.pair!==pair)return;
      v.preview=path.pts;
      if(!activeRoute){
        drawMapRoutes(v);
        fitMap(v);
      }
    });
  });
}
function fitMap(v){
  if(!v.endpoints||!v.el.clientWidth||!v.el.clientHeight)return;
  v.map.invalidateSize({pan:false});
  var points=v.endpoints.concat(mapRoutePoints(v)||[]);
  var bounds=L.latLngBounds(points.map(function(p){return [p.lat,p.lon]}));
  v.map.fitBounds(bounds,{paddingTopLeft:[36,42],paddingBottomRight:[32,32],maxZoom:17,animate:false});
}
function mapRoutePoints(v){
  if(activeRoute)return activeRoute.remaining;
  return S.trip&&S.trip.stage==='done'?null:v.preview;
}
function drawMapRoutes(v){
  var points=mapRoutePoints(v);
  var style=activeRoute&&activeRoute.pickup?'route-pickup':'route-trip';
  if(v.line&&(!points||v.routeStyle!==style)){
    v.route.clearLayers();
    v.line=null;
  }
  if(!points)return;
  var latLngs=points.map(function(p){return [p.lat,p.lon]});
  if(v.line)v.line.setLatLngs(latLngs);
  else{
    v.line=L.polyline(latLngs,{className:style,interactive:false}).addTo(v.route);
    v.routeStyle=style;
  }
}
function drawRoutes(fit){
  Object.values(views).forEach(function(v){drawMapRoutes(v);if(fit)fitMap(v)});
}
function updateMarkers(){
  Object.keys(views).forEach(function(n){
    var v=views[n];
    v.taxi.setLatLng([S.taxi.lat,S.taxi.lon]);
    v.pax.setLatLng([S.pax.lat,S.pax.lon]);
  });
}

/* ---------- movement ---------- */
var mover=null;
function stopMove(){if(mover){clearInterval(mover.timer);mover=null}S.moving=false}
function setTaxi(p,nextIndex){
  S.taxi={lat:p.lat,lon:p.lon};
  updateSharedMarkers(nextIndex);
}
function moveAlong(pts,onDone){
  stopMove();
  var cum=[0];for(var i=1;i<pts.length;i++)cum.push(cum[i-1]+hav(pts[i-1],pts[i])*1000);
  var total=cum[cum.length-1];
  if(total<1){S.remainingM=0;setTaxi(pts[pts.length-1],pts.length);publishTaxi(true);onDone&&onDone();return}
  var d=0,last=performance.now();S.moving=true;S.remainingM=total;
  mover={timer:setInterval(function(){
    var now=performance.now(),dt=(now-last)/1000;last=now;
    d+=SPEED_MS*S.speed*dt;
    if(d>=total){stopMove();S.remainingM=0;setTaxi(pts[pts.length-1],pts.length);publishTaxi(true);render();onDone&&onDone();return}
    var k=1;while(cum[k]<d)k++;
    var f=(d-cum[k-1])/((cum[k]-cum[k-1])||1);
    S.remainingM=total-d;
    setTaxi({lat:pts[k-1].lat+(pts[k].lat-pts[k-1].lat)*f,lon:pts[k-1].lon+(pts[k].lon-pts[k-1].lon)*f},k);
    publishTaxi(false);render();
  },100)};
}

/* ---------- trip flow ---------- */
function rid(){return 'T'+crypto.randomUUID()}
function sel(){return {from:STOP_BY($('#pFrom').value),to:STOP_BY($('#pTo').value),seats:parseInt($('#pSeats').value,10)||1}}
function quote(){
  var q=sel();
  if(!q.from||!q.to||q.from===q.to){
    $('#pFare').textContent='RM –';
    $('#pFareNote').textContent='';
    $('#bookingError').hidden=false;
    $('#bookingError').textContent='Pickup and drop-off are the same. Choose two different stops.';
    return null;
  }
  $('#bookingError').hidden=true;
  $('#bookingError').textContent='';
  var fare=fareBetween(q.from,q.to),km=fare.km,ps=fare.perSeat,total=ps*q.seats;
  $('#pFare').textContent=rm(total);
  $('#pFareNote').textContent=km.toFixed(1)+' km';
  return {km:km,perSeat:ps,total:total};
}
function activeTrip(){return S.trip&&S.trip.stage!=='done'&&S.trip.stage!=='declined'}
function requestRide(){
  var q=sel();
  if(q.from===q.to){
    $('#pFare').textContent='RM –';
    $('#pFareNote').textContent='';
    $('#bookingError').hidden=false;
    $('#bookingError').textContent='Pickup and drop-off are the same. Choose two different stops.';
    $('#bookingError').focus();
    setPMsg('Pickup and drop-off are the same. Choose two different stops.','bad');
    return;
  }
  if(!canAct('passenger')||activeTrip())return;
  var fare=fareBetween(q.from,q.to),km=fare.km,ps=fare.perSeat;
  var t={id:rid(),fromId:q.from.id,toId:q.to.id,seats:q.seats,perSeat:ps,
    fare:Math.round(ps*q.seats*100)/100,km:km,stage:'requested'};
  updateState(function(data){
    if(data.trip)return;
    data.balanceSen=DEMO_CARD_BALANCE_SEN;
    data.trip=t;
    return data;
  });
}
function cancelTrip(){
  if(!canAct('passenger')||!S.trip||!['requested','arriving','pay'].includes(S.trip.stage))return;
  updateTrip(S.trip.stage,function(data){delete data.trip;return data});
}
function newTrip(){
  if(!canAct('passenger')||!S.trip||!['done','declined'].includes(S.trip.stage))return;
  updateTrip(S.trip.stage,function(data){delete data.trip;return data});
}
function acceptTrip(){
  if(!canAct('driver')||!S.online)return;
  var start={lat:S.taxi.lat,lon:S.taxi.lon};
  updateTrip('requested',function(data,t){t.stage='arriving';t.pickupFrom=start;return data});
}
function changeStage(from,to){
  if(!canDriveTaxi())return;
  return updateTrip(from,function(data,t){
    t.stage=to;
    if(to==='pay'){
      delete t.pickupFrom;
      data.balanceSen=DEMO_CARD_BALANCE_SEN;
    }
    return data;
  });
}
function declineTrip(){return changeStage('requested','declined')}
function arrivedPickup(){return changeStage('arriving','pay')}
function startTrip(){return changeStage('paid','ontrip')}
function completeTrip(){return changeStage('ontrip','done')}
function checkArrival(){
  var t=S.trip;if(!t||S.src!=='device')return;
  if(t.stage==='arriving'&&hav(S.taxi,t.from)<0.06)arrivedPickup();
  if(t.stage==='ontrip'&&hav(S.taxi,t.to)<0.06)completeTrip();
}

/* ---------- payment ---------- */
function vState(el,cls,text,tid){
  el.classList.remove('v-read','v-ok','v-err');
  if(cls)el.classList.add('v-'+cls);
  $(tid).textContent=text;
}
function showCardReader(show){
  $('#cardError').hidden=show;
  $('#cardBalanceRow').hidden=show;
  $('#payCard .tng').hidden=!show;
  $('#validator').hidden=!show;
  $('#btnTap').hidden=!show;
  vState($('#validator'),'','Hold your card on the reader.','#vText');
}
function showCardBalanceError(fareSen){
  $('#cardErrorFare').textContent=rm(fareSen/100);
  $('#cardErrorText').textContent='Not enough balance. '+rm((fareSen-DEMO_CARD_BALANCE_SEN)/100)+' short.';
  $('#cardBalanceError').textContent=rm(DEMO_CARD_BALANCE_SEN/100);
  showCardReader(false);
}
function drawPaymentQR(){
  var t=S.trip;
  drawQR($('#qr'),'DEMO-PAY|'+t.id+'|'+t.fare.toFixed(2)+'|'+S.wallet);
}
function prepPay(){
  var fare=rm(S.trip.fare);
  $('#payDue').textContent=fare;
  $('#walletDue').textContent=fare;
  showCardReader(true);
  vState($('#wText'),'','','#wText');
  drawPaymentQR();
}
async function pay(isCard){
  if(!canAct('passenger')||!S.trip||S.trip.stage!=='pay'||S.paymentAttempt)return;
  var trip=S.trip, fareSen=Math.round(trip.fare*100);
  var wallet=S.wallet, method=isCard?"Touch 'n Go card":'E-wallet ('+wallet+')';
  var validator=isCard?$('#validator'):$('#wText'),label=isCard?'#vText':'#wText';
  var time=new Date().toISOString();
  var attempt={}, result, timer;
  S.paymentAttempt=attempt;
  render();
  vState(validator,'read',isCard?'Reading card…':'Waiting for wallet approval…',label);
  try{
    var payment=updateTrip('pay',function(data,t){
      if(data.failNext){
        data.failNext=false;
        data.lastPaymentError={tripId:trip.id,time:time};
        return data;
      }
      if(isCard&&fareSen>DEMO_CARD_BALANCE_SEN)return;
      data.balanceSen=DEMO_CARD_BALANCE_SEN;
      t.paid={method:method,at:time,cardBalanceAfterSen:isCard?DEMO_CARD_BALANCE_SEN-fareSen:null};
      t.stage='paid';
      if(!data.ledger)data.ledger={};
      data.ledger[t.id]={id:t.id,time:time,from:STOP_BY(t.fromId).short,
        to:STOP_BY(t.toId).short,seats:t.seats,amount:t.fare,method:method};
      return data;
    });
    // Firebase can keep a transaction pending while offline. Its trip-stage check also guards a retry.
    result=await Promise.race([payment,new Promise(function(resolve){
      timer=setTimeout(function(){resolve(null)},PAYMENT_TIMEOUT_MS);
    })]);
  }catch(error){
    syncError(error);
  }finally{
    clearTimeout(timer);
  }
  var data=result&&result.snapshot.val();
  var sameTrip=data&&data.trip&&data.trip.id===trip.id;
  var paid=sameTrip&&data.trip.paid;
  if(paid&&result.committed)beep(true);
  if(S.paymentAttempt!==attempt)return;
  S.paymentAttempt=null;
  render();
  if(paid){
    vState(validator,'ok','Payment received.',label);
  }else if(sameTrip&&result.committed){
    beep(false);
    var message=isCard?'Simulated payment declined. Try again.':wallet+' declined the payment. You were not charged.';
    vState(validator,'err',message,label);
  }else if(isCard&&sameTrip&&data.trip.stage==='pay'&&fareSen>DEMO_CARD_BALANCE_SEN){
    beep(false);
    showCardBalanceError(fareSen);
  }else{
    vState(validator,'err','Payment could not be confirmed. Check the sync status and try again.',label);
  }
}
function tapCard(){return pay(true)}
function approveWallet(){return pay(false)}
function drawQR(canvas,text){
  var ctx=canvas.getContext('2d'),size=canvas.width,n=0,dark=null;
  try{
    if(typeof qrcode==='function'){var q=qrcode(0,'M');q.addData(text);q.make();n=q.getModuleCount();dark=function(r,c){return q.isDark(r,c)}}
  }catch(e){dark=null}
  if(!dark){
    n=25;var seed=0;for(var i=0;i<text.length;i++)seed=(seed*31+text.charCodeAt(i))>>>0;
    var fin=function(r,c,r0,c0){var a=r-r0,b=c-c0;if(a<0||b<0||a>6||b>6)return null;return a===0||a===6||b===0||b===6||(a>=2&&a<=4&&b>=2&&b<=4)};
    dark=function(r,c){
      var f=fin(r,c,0,0);if(f===null)f=fin(r,c,0,n-7);if(f===null)f=fin(r,c,n-7,0);
      if(f!==null)return f;
      return (((r*73856093)^(c*19349663)^seed)>>>0)%3===0;
    };
  }
  var m=Math.floor(size/(n+2)),off=Math.floor((size-m*n)/2);
  ctx.fillStyle='#fff';ctx.fillRect(0,0,size,size);ctx.fillStyle='#000';
  for(var r=0;r<n;r++)for(var c=0;c<n;c++)if(dark(r,c))ctx.fillRect(off+c*m,off+r*m,m,m);
}

/* ---------- GPS ---------- */
var watchP=null,watchD=null;
function watchGPS(onPos,onErr){
  if(!('geolocation' in navigator)){onErr('This browser has no location support.');return null}
  try{
    return navigator.geolocation.watchPosition(function(p){onPos({lat:p.coords.latitude,lon:p.coords.longitude,acc:p.coords.accuracy})},
      function(e){onErr(e&&e.message?e.message:'Location was blocked.')},{enableHighAccuracy:true,maximumAge:2000,timeout:15000});
  }catch(e){onErr('Location is not available in this view.');return null}
}
function stopPassengerGPS(){
  if(watchP!==null)navigator.geolocation.clearWatch(watchP);
  var wasSharing=watchP!==null;
  watchP=null;
  $('#btnLoc').textContent='Use my GPS';
  $('#locMsg').textContent='GPS is visible to demo visitors.';
  if(wasSharing&&role==='passenger'&&ready)firebase.remove(sharedRef('passenger')).catch(syncError);
}
function togglePaxGPS(){
  if(watchP!==null){stopPassengerGPS();return}
  if(!canAct('passenger')||!activeTrip())return;
  var tripId=S.trip.id,target=sharedRef('passenger');
  $('#btnLoc').textContent='Stop using GPS';
  $('#locMsg').textContent='Asking for your location…';
  firebase.onDisconnect(target).remove().catch(syncError);
  watchP=watchGPS(function(p){
    if(!canAct('passenger')||!activeTrip()||S.trip.id!==tripId)return;
    firebase.set(target,{lat:p.lat,lon:p.lon,tripId:tripId}).catch(syncError);
    $('#locMsg').textContent='Sharing your GPS position with everyone using this demo. Accuracy about '+Math.round(p.acc)+' m.';
  },function(msg){
    stopPassengerGPS();
    $('#locMsg').textContent='GPS unavailable ('+msg+').';
  });
  if(watchP===null)$('#btnLoc').textContent='Use my GPS';
}
function clearDriverDevicePosition(){
  if(!canDriveTaxi())return;
  firebase.runTransaction(sharedRef('driver/position'),function(position){
    if(position&&position.source==='device')return null;
  },{applyLocally:false}).catch(syncError);
}
function setSrc(v){
  if(!canAct('driver'))return;
  if(v==='device')stopMove();
  if(S.src==='device'&&v!=='device')clearDriverDevicePosition();
  S.src=v;
  if(watchD!==null){navigator.geolocation.clearWatch(watchD);watchD=null}
  if(v==='device'){
    $('#dGpsMsg').textContent='Asking for your location...';
    watchD=watchGPS(function(p){
      if(!canDriveTaxi())return;
      setTaxi({lat:p.lat,lon:p.lon});
      if(activeTrip())publishTaxi(false);
      $('#dGpsMsg').textContent='Sharing your device GPS with everyone using this demo. Accuracy about '+Math.round(p.acc)+' m. Arrival is detected within 60 m of a stop.';
      checkArrival();render();
    },function(msg){
      clearDriverDevicePosition();
      watchD=null;S.src='sim';$('#dSrc').value='sim';
      $('#dGpsMsg').textContent='Device GPS is not available here ('+msg+'). Switched back to the simulated drive.';refreshRoute();render();
    });
    refreshRoute();
  }else{
    $('#dGpsMsg').textContent='Simulated drive moves the taxi along the route at about 30 km/h, scaled by the speed.';
    refreshRoute();
  }
  render();
}

/* ---------- ledger ---------- */
function renderLedger(){
  var list=$('#ledgerBody');list.textContent='';
  var card=0,wallet=0;
  S.ledger.forEach(function(e){
    var isCard=e.method.indexOf('card')>-1;
    if(isCard)card+=e.amount;else wallet+=e.amount;
    var row=document.createElement('li');row.className='ledger-entry';
    var line=document.createElement('div');line.className='ledger-line';
    var route=document.createElement('span');
    var amount=document.createElement('strong');amount.className='num';
    var details=document.createElement('span');details.className='ledger-meta';
    var from=e.from==='MIIT'?'UniKL MIIT':e.from,to=e.to==='MIIT'?'UniKL MIIT':e.to;
    route.textContent=from+' to '+to;
    amount.textContent=e.amount.toFixed(2);
    details.textContent=new Date(e.time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})+', '+e.seats+(e.seats===1?' seat, ':' seats, ')+e.method;
    line.appendChild(route);line.appendChild(amount);
    row.appendChild(line);row.appendChild(details);list.appendChild(row);
  });
  if(!S.ledger.length){
    var empty=document.createElement('li');
    empty.className='ledger-empty';empty.textContent='No paid trips yet.';list.appendChild(empty);
  }
  $('#sumTotal').textContent=rm(card+wallet);$('#sumTrips').textContent=String(S.ledger.length);
  $('#sumCard').textContent=rm(card);$('#sumWallet').textContent=rm(wallet);
}

/* ---------- render ---------- */
function setPMsg(text,cls){var m=$('#pMsg');m.textContent=text;m.className='msg'+(cls?' '+cls:'')}
function etaMin(){
  var t=S.trip;if(!t)return 0;
  var km;
  if(S.moving||S.remainingM>0)km=S.remainingM/1000;
  else{var tgt=t.stage==='arriving'?t.from:t.to;km=hav(S.taxi,tgt)*1.3}
  return Math.max(1,Math.round(km/30*60));
}
function render(){
  var t=S.trip,st=t?t.stage:'idle';
  var passengerPanel=$('#tab-passenger');
  if(passengerPanel.dataset.stage!==st){
    passengerPanel.dataset.stage=st;
    $('#passengerPanel').scrollTop=0;
  }
  $('#bookingCard').hidden=st!=='idle';
  $('#statusCard').hidden=st==='idle';
  if(t)$('#pTripSummary').textContent=stopName(t.from)+' to '+stopName(t.to)+' · '+rm(t.fare);
  var order=['requested','arriving','pay','ontrip','done'];
  var idx=st==='paid'?3:order.indexOf(st);
  $$('#steps li').forEach(function(li,i){li.className=(i<idx||st==='done'&&i<=4)?'done':(i===idx?'now':'')});
  var msg='',cls='';
  if(st==='idle')msg='Choose a pickup and drop-off stop.';
  else if(st==='requested')msg=S.online?'Request sent. Waiting for the driver to accept.':'Request sent. No driver is online yet. Open the Driver tab and switch on Online for trips.';
  else if(st==='arriving')msg='Taxi is on the way, about '+etaMin()+' min away.';
  else if(st==='pay')msg='Taxi has arrived. Pay '+rm(t.fare)+' to board.';
  else if(st==='paid'){
    var paidBalance=t.paid&&t.paid.cardBalanceAfterSen;
    msg=paidBalance===null||paidBalance===undefined?'Payment received. Boarding validated.':'Payment received. Card balance after fare '+rm(paidBalance/100)+'. Boarding validated.';
  }
  else if(st==='ontrip')msg='On the way to '+t.to.short+', about '+etaMin()+' min left.';
  else if(st==='done'){msg='Arrived at '+t.to.name+'. Thank you for riding.';cls='ok'}
  else if(st==='declined'){msg='The driver could not take this trip. You were not charged.';cls='bad'}
  if(!(cls==='bad'&&$('#pMsg').className.indexOf('bad')>-1&&st==='idle'))setPMsg(msg,cls);
  var busy=activeTrip();
  var pax=canAct('passenger'),driver=canAct('driver');
  $('#pFrom').disabled=busy||!pax;$('#pTo').disabled=busy||!pax;$('#pSeats').disabled=busy||!pax;
  $('#swapStops').disabled=busy||!pax;
  var seats=sel().seats;
  $('#seatCount').textContent=String(seats);
  $('#seatWord').textContent=seats===1?'seat':'seats';
  $$('.seat-options button').forEach(function(button){
    var n=Number(button.dataset.seats);
    button.disabled=busy||!pax;
    button.className=n<=seats?'filled':'';
    button.setAttribute('aria-pressed',String(n===seats));
  });
  $('#pCancel').disabled=!pax;$('#pPayCancel').disabled=!pax;$('#pNew').disabled=!pax;$('#btnLoc').disabled=watchP===null&&(!pax||!busy);
  $('#dOnline').checked=driverWantsOnline;
  $('#dOnline').disabled=!driver;
  $('#dAvailability').textContent=driverWantsOnline?'Online':'Offline';
  $('#dGoOnline').hidden=driverWantsOnline;
  $('#dGoOnline').disabled=!driver;
  $('#dSrc').disabled=!driver;$('#dSpeed').disabled=!driver;
  $('#failNext').disabled=!driver;$('#btnReset').disabled=!driver;
  $('#btnDecline').disabled=!driver;
  $('#btnArrived').disabled=!driver;$('#btnStart').disabled=!driver;$('#btnComplete').disabled=!driver;
  $('#walletChoice').disabled=!pax||!!S.paymentAttempt;
  $('#pBook').hidden=busy||st==='done'||st==='declined';$('#pBook').disabled=busy;
  $('#pCancel').hidden=!(st==='requested'||st==='arriving');
  $('#pNew').hidden=!(st==='done'||st==='declined');
  $('#payBox').hidden=st!=='pay';
  $('#btnTap').disabled=!pax||!!S.paymentAttempt;$('#btnWallet').disabled=!pax||!!S.paymentAttempt;
  var paid=t&&t.paid&&(st==='paid'||st==='ontrip'||st==='done');
  $('#stub').hidden=!paid;
  if(paid){
    $('#stId').textContent='#'+t.id;$('#stRoute').textContent=t.from.short+' to '+t.to.short;
    $('#stSeats').textContent=String(t.seats);$('#stMethod').textContent=t.paid.method;
    var cardPayment=t.paid.cardBalanceAfterSen!==null&&t.paid.cardBalanceAfterSen!==undefined;
    $('#stCardBalanceRow').hidden=!cardPayment;
    if(cardPayment)$('#stCardBalance').textContent=rm(t.paid.cardBalanceAfterSen/100);
    $('#stTime').textContent=new Date(t.paid.at).toLocaleString([], {day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'});
    $('#stTotal').textContent=rm(t.fare);
  }
  /* driver */
  $('#reqCard').hidden=st!=='requested';
  if(st==='requested'){
    $('#rqRoute').textContent=t.from.name+' to '+t.to.name;
    $('#rqMeta').textContent=t.seats+(t.seats>1?' seats':' seat')+', '+t.km.toFixed(1)+' km, fare '+rm(t.fare);
    $('#btnAccept').disabled=!driver||!S.online;
    $('#rqHint').textContent=S.online?'':'Switch on Online for trips to accept.';
  }
  var ds=driverWantsOnline?'Waiting for a trip':'You are offline';
  if(st==='requested'&&driverWantsOnline)ds='Trip request received.';
  if(st==='arriving')ds='Heading to '+t.from.short+' for pickup, about '+etaMin()+' min.';
  else if(st==='pay')ds='At pickup. Waiting for the passenger to pay '+rm(t.fare)+'.';
  else if(st==='paid')ds='Paid by '+t.paid.method+'. Boarding validated.';
  else if(st==='ontrip')ds='Trip to '+t.to.short+', about '+etaMin()+' min left.';
  else if(st==='done')ds='Trip complete. '+rm(t.fare)+' recorded.';
  else if(st==='declined')ds='Request declined.';
  $('#dStatus').textContent=ds;
  var booked=(t&&['arriving','pay','paid','ontrip'].indexOf(st)>-1)?t.seats:0;
  $$('#seatRow i').forEach(function(i,k){i.className=k<booked?'on':''});
  $('#seatTxt').textContent=booked+' of '+MAX_SEATS+' bookable seats';
  $('#seatTxt').hidden=!booked;
  var dev=S.src==='device';
  var showArrival=dev&&st==='arriving', showStart=st==='paid', showComplete=dev&&st==='ontrip';
  $('#btnArrived').hidden=!showArrival;
  $('#btnStart').hidden=!showStart;
  $('#btnComplete').hidden=!showComplete;
  $('#driverTripActions').hidden=!(showArrival||showStart||showComplete);
}

/* ---------- fares tab ---------- */
function renderMatrix(){
  var table=$('#matrix');table.textContent='';
  var body=document.createElement('tbody');
  var coordinates=$('#stopCoordinates');coordinates.textContent='';
  S.stops.forEach(function(to,rowIndex){
    var row=document.createElement('tr');
    S.stops.forEach(function(from,colIndex){
      if(rowIndex===colIndex){
        var heading=document.createElement('th');
        heading.scope='row';heading.textContent=stopName(to);
        row.appendChild(heading);
        return;
      }
      var cell=document.createElement('td');
      if(colIndex>rowIndex){
        cell.className='fare-gap';cell.setAttribute('aria-hidden','true');
      }else{
        var fare=fareBetween(from,to);
        var label=document.createElement('span');label.className='visually-hidden';
        label.textContent=stopName(from)+' to '+stopName(to)+', RM';
        var price=document.createElement('strong');price.textContent=fare.perSeat.toFixed(2);
        var distance=document.createElement('small');distance.textContent=fare.km.toFixed(1)+' km';
        cell.appendChild(label);cell.appendChild(price);cell.appendChild(distance);
      }
      row.appendChild(cell);
    });
    body.appendChild(row);
    var stop=document.createElement('li');
    stop.textContent=stopName(to)+' · '+to.lat+', '+to.lon;
    coordinates.appendChild(stop);
  });
  table.appendChild(body);
}
function fillSelects(keep){
  var f=$('#pFrom').value,t=$('#pTo').value;
  [$('#pFrom'),$('#pTo')].forEach(function(el){
    el.textContent='';
    S.stops.forEach(function(s){var o=document.createElement('option');o.value=s.id;o.textContent=stopName(s);el.appendChild(o)});
  });
  $('#pFrom').value=keep&&f?f:S.stops[0].id;
  $('#pTo').value=keep&&t?t:S.stops[1].id;
}

/* ---------- tabs ---------- */
var TABS=['passenger','driver','fares','assessment'];

function selectedTab(){return location.hash.slice(1).split('/')[0]||'passenger'}
function changeDemoRole(next){
  if(role===next)return;
  var wasDriving=isDriverSession();
  if(role==='passenger')stopPassengerGPS();
  if(role==='driver'&&!driverWantsOnline){
    stopMove();
    if(S.src==='device')clearDriverDevicePosition();
    if(watchD!==null)navigator.geolocation.clearWatch(watchD);
    watchD=null;
    S.src='sim';
    $('#dSrc').value='sim';
    $('#dGpsMsg').textContent='Simulated drive moves the taxi along the route at about 30 km/h, scaled by the speed.';
  }
  role=next;
  if(!wasDriving&&canDriveTaxi()){
    S.taxi=driverData.position||INITIAL_TAXI;
    refreshRoute();
  }
  updateSharedMarkers();
  refreshSyncStatus();
  render();
}
function showTab(name){
  if(!TABS.includes(name))name='passenger';
  TABS.forEach(function(t){$('#tab-'+t).hidden=t!==name});
  $$('#tabs button').forEach(function(b){b.setAttribute('aria-current',b.dataset.tab===name?'page':'false')});
  if(name==='passenger'||name==='driver')changeDemoRole(name);
  if(name==='passenger')ensureView('p','#pMap');
  if(name==='driver')ensureView('d','#dMap');
  var hash='#'+name;
  if(location.hash!==hash)history.replaceState(null,'',hash);
}
/* ---------- Firebase connection and shared state ---------- */
var INITIAL_TAXI={lat:3.1600,lon:101.7025};
var DRIVER_ONLINE_KEY='miit-driver-online';
var driverWantsOnline=readDriverOnline(), driverPresence=null;
var firebase, db, role=null, connected=null, ready=false, connectionError=null;
var seen={}, driverData={}, passengerPosition=null, lastTaxiWrite=0;

function dbRef(path){return firebase.ref(db,path)}
function sharedRef(path){return dbRef('publicDemo/'+path)}
function syncStatus(message){$('#syncStatus').textContent=message}
function syncError(error){
  var code=error.code||'';
  if(code==='auth/operation-not-allowed'){
    syncStatus('Sync setup needed. Enable Anonymous sign-in in Firebase.');
    return;
  }
  if(code.toUpperCase()==='PERMISSION_DENIED'){
    syncStatus('Sync access denied. Check the publicDemo rules in Firebase.');
    return;
  }
  syncStatus('Sync error. '+(code||error.message||'Try refreshing.'));
}
function watchShared(path,receive){
  firebase.onValue(sharedRef(path),function(snapshot){
    seen[path]=true;
    receive(snapshot.val());
    var becameReady=!ready&&seen.state&&seen.driver&&seen.passenger;
    ready=!!(seen.state&&seen.driver&&seen.passenger);
    if(becameReady&&connected){
      syncDriverPresence();
      refreshRoute();
    }
    refreshSyncStatus();
    render();
  },function(error){
    connectionError=error;
    ready=false;
    refreshSyncStatus();
    render();
  });
}
function refreshSyncStatus(){
  if(connectionError){syncError(connectionError);return}
  if(!ready||connected===null){
    syncStatus('Connecting to the public demo…');
    return;
  }
  syncStatus(connected?'Synced':'Offline. Trip controls are paused.');
}
function syncReady(){return ready&&connected&&!connectionError}
function canAct(who){return syncReady()&&role===who}
function isDriverSession(){return driverWantsOnline||role==='driver'}
function canDriveTaxi(){return syncReady()&&isDriverSession()}
function updateState(change){
  if(!syncReady())return Promise.resolve(null);
  return firebase.runTransaction(sharedRef('state'),function(current){
    var data=current||{balanceSen:DEMO_CARD_BALANCE_SEN};
    return change(data);
  },{applyLocally:false}).catch(function(error){syncError(error);return null});
}
function updateTrip(expectedStage,change){
  var id=S.trip&&S.trip.id;
  return updateState(function(data){
    var trip=data.trip;
    if(!trip||trip.id!==id||trip.stage!==expectedStage)return;
    return change(data,trip);
  });
}
function stageKey(trip){return trip?trip.id+':'+trip.stage:''}
function storedPosition(trip){
  var p=driverData.position;
  return p&&p.stage===stageKey(trip)?p:null;
}
function updateSharedMarkers(nextIndex){
  var t=S.trip,position=storedPosition(t);
  if(!isDriverSession()){
    var last=driverData.position;
    if(t&&t.stage==='arriving')S.taxi=position||t.pickupFrom||last||INITIAL_TAXI;
    else if(t&&t.stage==='ontrip')S.taxi=position||(last&&last.stage&&last.stage.indexOf(t.id+':')===0?last:t.from);
    else S.taxi=position||(t&&t.stage==='done'?t.to:last||INITIAL_TAXI);
    S.remainingM=position?position.remainingM:0;
  }
  var sharedPax=t&&passengerPosition&&passengerPosition.tripId===t.id?passengerPosition:null;
  S.pax=sharedPax||(t?(t.stage==='ontrip'||t.stage==='done'?S.taxi:t.from):STOP_BY($('#pFrom').value));
  updateMarkers();
  updateDrivingRoute(nextIndex);
}
function publishTaxi(force){
  if(!canDriveTaxi())return;
  var now=Date.now();
  if(!force&&now-lastTaxiWrite<1000)return;
  lastTaxiWrite=now;
  firebase.set(sharedRef('driver/position'),{
    lat:S.taxi.lat,lon:S.taxi.lon,remainingM:S.remainingM,stage:stageKey(S.trip),source:S.src
  }).catch(syncError);
}
function applySharedState(value){
  var data=value||{}, oldKey=stageKey(S.trip), previousLedger=S.ledger;
  var t=data.trip;
  S.trip=t?Object.assign({},t,{from:STOP_BY(t.fromId),to:STOP_BY(t.toId)}):null;
  S.failNext=!!data.failNext;
  $('#failNext').checked=S.failNext;
  S.ledger=Object.values(data.ledger||{}).sort(function(a,b){return b.time.localeCompare(a.time)});
  if(JSON.stringify(previousLedger)!==JSON.stringify(S.ledger))renderLedger();
  if(S.trip){
    $('#pFrom').value=S.trip.fromId;
    $('#pTo').value=S.trip.toId;
    $('#pSeats').value=String(S.trip.seats);
    quote();
  }
  var stageChanged=oldKey!==stageKey(S.trip);
  if(stageChanged){
    S.paymentAttempt=null;
    stopMove();
    S.remainingM=0;
    activeRoute=null;
    if(S.trip&&S.trip.stage==='pay')prepPay();
    if(!activeTrip()){
      if(role==='passenger')stopPassengerGPS();
      if(isDriverSession()&&S.src==='device')clearDriverDevicePosition();
    }
  }
  updateSharedMarkers();
  refreshMapSelection();
  if(stageChanged){startSimulatedRoute();drawRoutes(true)}
}
function updateDrivingRoute(nextIndex){
  var t=S.trip;
  if(!t||!['arriving','ontrip'].includes(t.stage))return;
  var position=storedPosition(t);
  var source=isDriverSession()?S.src:((position||driverData.position||{}).source||'sim');
  var tripStage=stageKey(t);
  if(!activeRoute||activeRoute.key!==tripStage||activeRoute.source!==source){
    activeRoute={key:tripStage,source:source,pickup:t.stage==='arriving',destination:t.stage==='arriving'?t.from:t.to};
  }
  var route=activeRoute;
  var match=nextIndex===undefined&&route.points&&nearestRouteSegment(route.points,S.taxi);
  var offRoute=match&&match.distanceM>OFF_ROUTE_METERS&&hav(S.taxi,route.origin)*1000>OFF_ROUTE_METERS;
  if(nextIndex!==undefined&&route.points)route.remaining=[S.taxi].concat(route.points.slice(nextIndex));
  else if(!match||offRoute)route.remaining=[S.taxi,route.destination];
  else route.remaining=[S.taxi].concat(route.points.slice(match.nextIndex));
  if(source==='device')S.remainingM=lineLen(route.remaining)*1000;
  drawRoutes(false);
  if((!route.points||offRoute)&&!route.pending&&(!route.origin||Date.now()-route.requestedAt>=REROUTE_INTERVAL_MS)){
    requestDrivingRoute(route);
  }
}
function requestDrivingRoute(route){
  route.pending=true;
  var origin={lat:S.taxi.lat,lon:S.taxi.lon}, first=!route.points;
  route.requestedAt=Date.now();
  getPath(origin,route.destination).then(function(path){
    if(activeRoute!==route)return;
    route.pending=false;
    route.origin=origin;
    var end=path.pts[path.pts.length-1];
    route.points=end&&end.lat===route.destination.lat&&end.lon===route.destination.lon?path.pts:path.pts.concat(route.destination);
    updateDrivingRoute();
    if(first)drawRoutes(true);
    startSimulatedRoute();
  });
}
function startSimulatedRoute(){
  var route=activeRoute;
  if(!route||!route.points||!canDriveTaxi()||S.src!=='sim'||S.moving)return;
  route.points=route.remaining;
  moveAlong(route.points,route.pickup?arrivedPickup:completeTrip);
}
function refreshRoute(){
  updateDrivingRoute();
  startSimulatedRoute();
}
function readDriverOnline(){
  try{return sessionStorage.getItem(DRIVER_ONLINE_KEY)==='1'}
  catch(error){return false}
}
function rememberDriverOnline(online){
  driverWantsOnline=online;
  try{sessionStorage.setItem(DRIVER_ONLINE_KEY,online?'1':'0')}
  catch(error){/* The in-memory choice still applies when browser storage is unavailable. */}
}
function syncDriverPresence(){
  if(!syncReady()||!driverWantsOnline){
    var previous=driverPresence;
    driverPresence=null;
    if(previous&&connected)firebase.remove(previous).catch(syncError);
    return;
  }
  if(driverPresence)return;
  // A delayed disconnect from the old page can only remove that page's entry.
  var target=sharedRef('driver/presence/'+crypto.randomUUID());
  driverPresence=target;
  firebase.onDisconnect(target).remove().then(function(){
    if(driverPresence===target&&syncReady()&&driverWantsOnline){
      return firebase.set(target,true);
    }
  }).catch(function(error){
    if(driverPresence===target){
      driverPresence=null;
      syncError(error);
    }
  });
}
function setOnline(online){
  if(!canAct('driver'))return;
  rememberDriverOnline(online);
  syncDriverPresence();
  render();
}
async function initSync(){
  var config=window.MIIT_FIREBASE_CONFIG;
  if(!config||!config.databaseURL||Object.values(config).some(function(value){
    return typeof value==='string'&&value.indexOf('PASTE_')===0;
  })){
    syncStatus('Set your Firebase web configuration in firebase-config.js.');
    return;
  }
  try{
    var cdn='https://www.gstatic.com/firebasejs/12.7.0/';
    var sdk=await Promise.all([import(cdn+'firebase-app.js'),import(cdn+'firebase-auth.js'),import(cdn+'firebase-database.js')]);
    firebase=Object.assign({},sdk[0],sdk[1],sdk[2]);
    var app=firebase.initializeApp(config,'miit-demo');
    db=firebase.getDatabase(app);
    var auth=firebase.getAuth(app);
    await auth.authStateReady();
    if(!auth.currentUser)await firebase.signInAnonymously(auth);

    watchShared('driver',function(data){
      var first=!driverData.position;
      driverData=data||{};
      S.online=driverData.online===true||Object.values(driverData.presence||{}).includes(true);
      if(isDriverSession()&&first&&driverData.position)S.taxi=driverData.position;
      updateSharedMarkers();
    });
    watchShared('passenger',function(data){passengerPosition=data;updateSharedMarkers()});
    watchShared('state',applySharedState);
    firebase.onValue(dbRef('.info/connected'),function(snapshot){
      connected=snapshot.val()===true;
      if(!connected)stopMove();
      syncDriverPresence();
      if(connected&&ready)refreshRoute();
      refreshSyncStatus();
      render();
    },function(error){
      connectionError=error;
      refreshSyncStatus();
    });
  }catch(error){
    connectionError=error;
    refreshSyncStatus();
  }
}

/* ---------- init ---------- */
function init(){
  $('#appVersion').textContent='Version '+APP_VERSION;
  $('#cardBal').textContent=rm(DEMO_CARD_BALANCE_SEN/100);
  var seatsSel=$('#pSeats');for(var i=1;i<=MAX_SEATS;i++){var o=document.createElement('option');o.value=i;o.textContent=i;seatsSel.appendChild(o)}
  fillSelects(false);
  var f=STOP_BY($('#pFrom').value);S.pax={lat:f.lat,lon:f.lon};
  renderLedger();renderMatrix();quote();render();
  var walletChoice=$('#walletChoice');
  walletChoice.value=S.wallet;
  walletChoice.addEventListener('change',function(){
    S.wallet=this.value;
    if(S.trip&&S.trip.stage==='pay'){
      vState($('#wText'),'','','#wText');
      drawPaymentQR();
    }
  });
  $('#tabs').addEventListener('click',function(e){var b=e.target.closest('button[data-tab]');if(b)showTab(b.dataset.tab)});
  $$('[data-view]').forEach(function(button){
    button.addEventListener('click',function(){showTab(button.dataset.view)});
  });
  window.addEventListener('hashchange',function(){showTab(selectedTab())});
  function updateBooking(){
    updateSharedMarkers();
    quote();
    refreshMapSelection();
    render();
  }
  ['#pFrom','#pTo','#pSeats'].forEach(function(s){$(s).addEventListener('change',updateBooking)});
  $('#swapStops').addEventListener('click',function(){
    var first=$('#pFrom').value;
    $('#pFrom').value=$('#pTo').value;
    $('#pTo').value=first;
    updateBooking();
  });
  $$('.seat-options button').forEach(function(button){
    button.addEventListener('click',function(){
      $('#pSeats').value=button.dataset.seats;
      updateBooking();
    });
  });
  $('#pBook').addEventListener('click',requestRide);
  $('#pCancel').addEventListener('click',cancelTrip);
  $('#pPayCancel').addEventListener('click',cancelTrip);
  $('#pNew').addEventListener('click',newTrip);
  $('#btnLoc').addEventListener('click',togglePaxGPS);
  $('#tabCard').addEventListener('click',function(){S.payTab='card';$('#tabCard').setAttribute('aria-selected','true');$('#tabWallet').setAttribute('aria-selected','false');$('#payCard').hidden=false;$('#payWallet').hidden=true});
  $('#tabWallet').addEventListener('click',function(){S.payTab='wallet';$('#tabCard').setAttribute('aria-selected','false');$('#tabWallet').setAttribute('aria-selected','true');$('#payCard').hidden=true;$('#payWallet').hidden=false});
  $('#btnTap').addEventListener('click',tapCard);
  $('#btnWallet').addEventListener('click',approveWallet);
  $('#dOnline').addEventListener('change',function(){setOnline(this.checked)});
  $('#dGoOnline').addEventListener('click',function(){setOnline(true)});
  $('#dSrc').addEventListener('change',function(){setSrc(this.value)});
  $('#dSpeed').addEventListener('change',function(){S.speed=parseFloat(this.value)||8});
  $('#btnAccept').addEventListener('click',acceptTrip);
  $('#btnDecline').addEventListener('click',declineTrip);
  $('#btnArrived').addEventListener('click',arrivedPickup);
  $('#btnStart').addEventListener('click',startTrip);
  $('#btnComplete').addEventListener('click',completeTrip);
  $('#failNext').addEventListener('change',function(){
    if(!canAct('driver'))return;
    var fail=this.checked;
    updateState(function(data){data.failNext=fail;return data});
  });
  $('#btnReset').addEventListener('click',function(){
    if(!canAct('driver'))return;
    var tripId=S.trip?S.trip.id:null;
    updateState(function(data){
      var currentTripId=data.trip?data.trip.id:null;
      if(currentTripId!==tripId)return;
      if(tripId&&data.ledger)delete data.ledger[tripId];
      delete data.trip;
      delete data.failNext;
      delete data.lastPaymentError;
      data.balanceSen=DEMO_CARD_BALANCE_SEN;
      return data;
    });
  });
  $$('.tc').forEach(function(s){s.addEventListener('change',function(){
    var p=$$('.tc').filter(function(x){return x.value==='Pass'}).length;
    $('#tcSummary').textContent=p+' of '+$$('.tc').length+' passed';
  })});
  showTab(selectedTab());
  initSync();
}
init();
})();
