let token=localStorage.getItem("wrs_market_token")||"";
let user=null;
let role=localStorage.getItem("wrs_market_role")||"customer";
let selectedListing=null;
let selectedOffer=null;
let lastListScreen="myListings";
let uploadFiles=[];
let collectorDocFiles=[];
const MARKETPLACE_FEE_RATE = 0.175;
function feeBreakdown(amount){const bid=Number(amount)||0;const fee=Math.round(bid*MARKETPLACE_FEE_RATE*100)/100;const total=Math.round((bid+fee)*100)/100;return {bid,fee,total};}

function isValidUkPostcode(postcode){return /^([A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})$/i.test(String(postcode||"").trim())}
async function api(path, opts={}){
  opts.headers=opts.headers||{};
  if(token) opts.headers.Authorization="Bearer "+token;
  if(opts.body && !(opts.body instanceof FormData)) opts.headers["Content-Type"]="application/json";
  const res=await fetch(path, opts);
  const data=await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(data.error||"Request failed");
  return data;
}
function toast(msg){const t=document.getElementById("toast");t.textContent=msg;t.style.display="block";setTimeout(()=>t.style.display="none",1800)}
function go(id){
  document.querySelectorAll(".screen").forEach(s=>s.classList.remove("active"));
  const screen=document.getElementById(id);
  if(screen) screen.classList.add("active");
  document.querySelectorAll(".nav-item,.bottom-mobile button").forEach(b=>b.classList.remove("active"));
  const navId = id==="dashboard" ? "dashboard" : (id==="collectorJobs"||id==="myListings"||id==="listingDetail"||id==="offers" ? "listings" : id);
  const nav=document.getElementById("nav-"+navId);
  if(nav) nav.classList.add("active");
  document.querySelectorAll(".side-nav .nav-item").forEach(btn=>{
    if(btn.textContent.toLowerCase().includes(id==="dashboard"?"dashboard":id==="create"?"post":id==="bookings"?"bookings":id==="account"?"profile":"")) btn.classList.add("active");
  });
  if(id==="myListings") loadMyListings();
  if(id==="collectorJobs") loadCollectorJobs();
  if(id==="bookings") loadBookings();
  if(id==="account") refreshAccount();
  if(id==="collectorHome") loadCollectorDashboard();
  if(id==="collectorActive") loadCollectorActiveJobs();
  if(id==="collectorEarnings") loadCollectorEarnings();
  if(id==="dashboard") refreshDashboardStats();
  window.scrollTo(0,0);
}
function setRole(r){
  role=r; localStorage.setItem("wrs_market_role",role);
  const roleCustomerEl=document.getElementById("roleCustomer");
  const roleCollectorEl=document.getElementById("roleCollector");
  if(roleCustomerEl) roleCustomerEl.classList.toggle("active",r==="customer");
  if(roleCollectorEl) roleCollectorEl.classList.toggle("active",r==="collector");
}
async function register(){
  try{
    const data=await api("/api/register",{method:"POST",body:JSON.stringify({
      name:document.getElementById("regName").value,
      email:document.getElementById("regEmail").value,
      phone:document.getElementById("regPhone").value,
      password:document.getElementById("regPassword").value,
      role:document.getElementById("regRole").value
    })});
    token=data.token; user=data.user; role=user.role; localStorage.setItem("wrs_market_token",token); localStorage.setItem("wrs_market_role",role);
    refreshAccount(); toast("Account created");
  }catch(e){alert(e.message)}
}
async function login(){
  try{
    const data=await api("/api/login",{method:"POST",body:JSON.stringify({
      email:document.getElementById("loginEmail").value,
      password:document.getElementById("loginPassword").value
    })});
    token=data.token; user=data.user; role=user.role; localStorage.setItem("wrs_market_token",token); localStorage.setItem("wrs_market_role",role);
    refreshAccount(); toast("Logged in");
  }catch(e){alert(e.message)}
}
function logout(){token="";user=null;localStorage.removeItem("wrs_market_token");refreshAccount();toast("Logged out")}
async function loadMe(){if(!token)return;try{const data=await api("/api/me");user=data.user;role=user.role;localStorage.setItem("wrs_market_role",role);refreshAccount()}catch(e){logout()}}
function refreshAccount(){
  document.getElementById("loggedOut").classList.toggle("hidden",!!user);
  document.getElementById("loggedIn").classList.toggle("hidden",!user);
  if(user){
    const tn=document.getElementById("topName"); if(tn) tn.textContent=user.name;
    const tr=document.getElementById("topRole"); if(tr) tr.textContent=user.role;
    document.getElementById("meName").textContent=user.name;
    document.getElementById("meEmail").textContent=user.email;
    document.getElementById("meRole").textContent=user.role;
    setRole(user.role);
  }else setRole(role);
}
function renderPreviews(files){
  const grid=document.getElementById("listingPreviews");
  grid.innerHTML="";
  uploadFiles=files;
  Array.from(files).forEach(file=>{
    const div=document.createElement("div");div.className="preview";
    if(file.type.startsWith("image/")){
      const img=document.createElement("img");img.src=URL.createObjectURL(file);div.appendChild(img);
    }
    const name=document.createElement("div");name.textContent=file.name;div.appendChild(name);grid.appendChild(div);
  });
}
async function createListing(){
  if(!token){go("account");return alert("Please log in or register first.");}
  try{
    const fd=new FormData();
    const listing={
      title:document.getElementById("listingTitle").value,
      description:document.getElementById("listingDescription").value,
      address:document.getElementById("listingAddress").value,
      postcode:document.getElementById("listingPostcode").value,
      wasteType:document.getElementById("listingWasteType").value,
      loadKey:document.getElementById("listingLoad").value,
      access:document.getElementById("listingAccess").value,
      date:document.getElementById("listingDate").value,
      reusePossible:document.getElementById("reusePossible").checked
    };
    fd.append("listing",JSON.stringify(listing));
    Array.from(uploadFiles).forEach(f=>fd.append("files",f));
    const data=await api("/api/listings",{method:"POST",body:fd});
    toast("Listing posted");
    selectedListing=data.listing;
    go("myListings");
  }catch(e){alert(e.message)}
}
function listingCard(l, mode="customer"){
  const statusClass=l.status==="open"?"orange":l.status==="booked"?"":"red";
  const emoji=l.wasteType?.includes("Garden")?"🌿":l.wasteType?.includes("Furniture")?"🛋":"🗑";
  return `<div class="card listing" onclick="openListing('${l.id}','${mode}')">
    <div class="listing-img">${emoji}</div>
    <div class="listing-body">
      <div class="listing-title"><div><h3>${l.title||"Waste collection"}</h3><div class="meta">${l.postcode||""} · ${l.wasteType||""} · ${l.loadKey||""}</div></div><span class="status ${statusClass}">${l.status}</span></div>
      <p class="meta">${l.description||""}</p>
      <div><span class="pill">${l.reusePossible?"Reusable possible":"Disposal only"}</span><span class="pill">${l.offerCount||0} offers</span></div>
    </div>
  </div>`;
}
async function loadMyListings(){
  if(!token){document.getElementById("myListingsList").innerHTML='<div class="card"><strong>Please log in</strong><p class="sub">Create an account to view your listings.</p><button class="btn btn-green" onclick="go(\'account\')">Login / Register</button></div>';return;}
  const data=await api("/api/my-listings");
  document.getElementById("myListingsList").innerHTML=(data.listings||[]).map(l=>listingCard(l,"customer")).join("")||'<div class="card"><strong>No listings yet</strong><p class="sub">Post a waste job to start receiving offers.</p><button class="btn btn-green" onclick="go(\'create\')">Post Listing</button></div>';
}
async function loadCollectorJobs(){
  if(!token){document.getElementById("collectorJobList").innerHTML='<div class="card"><strong>Please log in as collector</strong><p class="sub">Collectors can quote for open jobs.</p><button class="btn btn-green" onclick="go(\'account\')">Login / Register</button></div>';return;}
  const data=await api("/api/listings/open");
  document.getElementById("collectorJobList").innerHTML=(data.listings||[]).map(l=>listingCard(l,"collector")).join("")||'<div class="card"><strong>No open jobs</strong><p class="sub">New marketplace jobs will appear here.</p></div>';
}
async function openListing(id, mode){
  lastListScreen=mode==="collector"?"collectorJobs":"myListings";
  const data=await api("/api/listings/"+id);
  selectedListing=data.listing;
  renderListingDetail(mode);
  go("listingDetail");
}
function renderListingDetail(mode){
  const l=selectedListing;
  document.getElementById("listingDetailBox").innerHTML=`<div class="card listing">
    <div class="listing-img">🗑</div>
    <div class="listing-body">
      <h2>${l.title}</h2>
      <p class="meta">${l.address||""}<br>${l.postcode||""}</p>
      <p>${l.description||""}</p>
      <span class="pill">${l.wasteType}</span><span class="pill">${l.loadKey}</span><span class="pill">${l.access}</span><span class="pill">${l.reusePossible?"Reusable possible":"Disposal only"}</span>
    </div>
  </div>
  ${mode==="collector"?collectorOfferForm(l):customerOfferButton(l)}`;
}
function collectorOfferForm(l){
  return `<div class="card"><h3>Submit offer</h3>
    <div class="rule-box"><strong>Fixed price rule</strong>Your offer is fixed once accepted. You cannot increase the price after confirmation unless the waste is materially different from the listing/photos or undisclosed access issues are found.</div>
    <input class="input" id="offerAmount" type="number" placeholder="Offer amount e.g. 120">
    <textarea class="input" id="offerMessage" placeholder="Message to customer e.g. Can collect tomorrow morning"></textarea>
    <label style="font-size:12px;display:block;margin:8px 0"><input id="offerFixedPriceAgree" type="checkbox"> I understand this offer is fixed after acceptance unless waste is not as shown.</label>
    <button class="btn btn-green" onclick="submitOffer('${l.id}')">Send Offer</button>
  </div>`;
}
function customerOfferButton(l){
  return `<button class="btn btn-green" onclick="loadOffers('${l.id}')">View Offers (${l.offers?.length||0})</button>`;
}
async function submitOffer(listingId){
  if(!document.getElementById("offerFixedPriceAgree")?.checked){
    alert("Please confirm you understand the fixed price rule before submitting an offer.");
    return;
  }
  try{
    await api(`/api/listings/${listingId}/offers`,{method:"POST",body:JSON.stringify({
      amount:Number(document.getElementById("offerAmount").value),
      message:document.getElementById("offerMessage").value,
      fixedPriceAcknowledged:true
    })});
    toast("Offer sent");
    go("collectorJobs");
  }catch(e){alert(e.message)}
}
async function loadOffers(listingId){
  const data=await api(`/api/listings/${listingId}/offers`);
  selectedListing=data.listing;
  document.getElementById("offersList").innerHTML=(data.offers||[]).map(o=>{const f=feeBreakdown(o.amount);return `<div class="offer">
    <div class="offer-head"><div><div class="collector">${o.collectorName}</div><div class="rating">★★★★★ 5.0</div><p class="meta">${o.message||""}</p></div><div style="text-align:right"><div class="offer-price">£${f.total.toFixed(2).replace('.00','')}</div><div class="meta">Collector bid £${f.bid.toFixed(2).replace('.00','')}<br>WRS fee £${f.fee.toFixed(2).replace('.00','')}</div></div></div>
    <p class="meta"><strong>Fixed agreed price:</strong> By accepting and paying, this price is locked and cannot be increased unless the waste is materially different from the listing/photos.</p><button class="btn btn-green" onclick="acceptOffer('${listingId}','${o.id}')">Accept & Pay</button>
  </div>`}).join("")||'<div class="card"><strong>No offers yet</strong><p class="sub">Collectors will send offers soon.</p></div>';
  go("offers");
}
async function acceptOffer(listingId, offerId){
  try{
    const ok = confirm("You are accepting this bid and will pay now. This is a fixed agreed price and cannot be increased unless the waste is materially different from the listing/photos. Continue to secure payment?");
    if(!ok) return;
    const data=await api(`/api/listings/${listingId}/offers/${offerId}/accept`,{method:"POST"});
    if(data.url) window.location.href=data.url;
    else alert("Could not start payment.");
  }catch(e){alert(e.message)}
}
async function payForAcceptedOffer(){
  try{
    const data=await api(`/api/listings/${selectedListing.id}/pay`,{method:"POST"});
    if(data.url) window.location.href=data.url;
  }catch(e){alert(e.message)}
}
async function loadBookings(){
  if(!token){document.getElementById("bookingsList").innerHTML='<div class="card"><strong>Please log in</strong></div>';return;}
  const data=await api("/api/bookings");
  document.getElementById("bookingsList").innerHTML=(data.bookings||[]).map(b=>`<div class="booking-card">
    <strong>${b.bookingRef}</strong><span class="status">${b.status}</span><div style="clear:both"></div>
    <p class="meta">${b.title}<br>${b.postcode||""}</p>
    <div class="price">£${b.amount}</div>
    <p class="meta">Collector bid: £${b.collectorBid||""}<br>WRS fee: £${b.marketplaceFee||""}<br>Payout: ${b.payoutStatus||"not_ready"}</p>
    <button class="btn btn-light" style="margin-top:8px" onclick="showTippingForm('${b.bookingRef}')">Add tipping location</button>
    <button class="btn btn-green" style="margin-top:8px" onclick="completeJob('${b.bookingRef}')">Complete Job</button>
    <button class="btn btn-light" style="margin-top:8px" onclick="downloadWTN('${b.bookingRef}')">Download WTN</button>
  </div>`).join("")||'<div class="card"><strong>No bookings yet</strong></div>';
}

async function adminPayCollector(bookingRef){
  const key=document.getElementById("adminKey").value;
  const reference=prompt("Payment reference / bank transfer reference:");
  if(reference===null) return;
  const res=await fetch(`/api/admin/bookings/${bookingRef}/pay-collector`,{
    method:"POST",
    headers:{"Content-Type":"application/json","x-admin-key":key},
    body:JSON.stringify({method:"manual_bank_transfer",reference})
  });
  const data=await res.json();
  if(data.error){alert(data.error);return;}
  toast("Collector marked as paid");
  loadAdmin();
}

async function loadAdmin(){
  try{
    const key=document.getElementById("adminKey").value;
    const data=await fetch("/api/admin/marketplace",{headers:{"x-admin-key":key}}).then(r=>r.json());
    const bookings=(data.bookings||[]).map(b=>`<div class="card"><strong>${b.bookingRef}</strong><span class="status">${b.status}</span><p class="meta">Payout: ${b.payoutStatus||""}<br>Collector payout: £${b.collectorBid||""}<br>WRS fee: £${b.marketplaceFee||""}</p>${b.payoutStatus==="awaiting_payout"?`<button class="btn btn-green" onclick="adminPayCollector('${b.bookingRef}')">Pay Collector</button>`:""}<pre>${JSON.stringify(b,null,2)}</pre></div>`).join("");
    document.getElementById("adminOut").innerHTML=bookings || `<div class="card"><pre>${JSON.stringify(data,null,2)}</pre></div>`;
  }catch(e){alert("Admin error")}
}

function renderCollectorDocs(files){
  const grid=document.getElementById("collectorDocPreviews");
  if(!grid) return;
  grid.innerHTML="";
  collectorDocFiles=files;
  Array.from(files).forEach(file=>{
    const div=document.createElement("div");div.className="preview";
    if(file.type.startsWith("image/")){
      const img=document.createElement("img");img.src=URL.createObjectURL(file);div.appendChild(img);
    }
    const name=document.createElement("div");name.textContent=file.name;div.appendChild(name);grid.appendChild(div);
  });
}
async function applyCollector(){
  if(!document.getElementById("collectorAgree").checked){
    alert("Please confirm the compliance declaration.");
    return;
  }
  try{
    const fd=new FormData();
    fd.append("application", JSON.stringify({
      name:document.getElementById("collectorName").value,
      email:document.getElementById("collectorEmail").value,
      phone:document.getElementById("collectorPhone").value,
      company:document.getElementById("collectorCompany").value,
      wasteLicence:document.getElementById("collectorWasteLicence").value,
      insurance:document.getElementById("collectorInsurance").value,
      vehicle:document.getElementById("collectorVehicle").value,
      areas:document.getElementById("collectorAreas").value,
      password:document.getElementById("collectorPassword").value
    }));
    Array.from(collectorDocFiles).forEach(f=>fd.append("documents",f));
    const data=await fetch("/api/collector-apply",{method:"POST",body:fd}).then(r=>r.json());
    if(data.error) throw new Error(data.error);
    toast("Application submitted");
    go("collectorPending");
  }catch(e){alert(e.message)}
}


let tippingFiles=[];
function showTippingForm(bookingRef){
  document.getElementById("tippingBookingRef").value=bookingRef;
  go("tipping");
}
function renderTippingEvidence(files){
  const grid=document.getElementById("tippingEvidencePreviews");
  if(!grid) return;
  grid.innerHTML="";
  tippingFiles=files;
  Array.from(files).forEach(file=>{
    const div=document.createElement("div");div.className="preview";
    if(file.type.startsWith("image/")){
      const img=document.createElement("img");img.src=URL.createObjectURL(file);div.appendChild(img);
    }
    const name=document.createElement("div");name.textContent=file.name;div.appendChild(name);grid.appendChild(div);
  });
}
async function saveTippingLocation(){
  try{
    const bookingRef=document.getElementById("tippingBookingRef").value;
    const fd=new FormData();
    fd.append("tipping", JSON.stringify({
      siteName:document.getElementById("tipSiteName").value,
      siteAddress:document.getElementById("tipSiteAddress").value,
      permitNumber:document.getElementById("tipPermit").value,
      tippedAt:document.getElementById("tipDateTime").value,
      wasteTypeAccepted:document.getElementById("tipWasteType").value,
      weighbridgeReference:document.getElementById("tipWeighbridge").value,
      confirmed:document.getElementById("tipConfirmed").checked
    }));
    Array.from(tippingFiles).forEach(f=>fd.append("tippingEvidence",f));
    const res=await fetch(`/api/bookings/${bookingRef}/tipping`,{method:"POST",headers: token?{Authorization:"Bearer "+token}:{},body:fd});
    const data=await res.json();
    if(data.error) throw new Error(data.error);
    toast("WTN generated");
    go("bookings");
  }catch(e){alert(e.message)}
}

async function completeJob(bookingRef){
  try{
    const data=await api(`/api/bookings/${bookingRef}/complete`,{method:"POST"});
    toast("Job completed. Awaiting payout.");
    loadBookings();
  }catch(e){
    alert(e.message || "Complete job failed. Make sure tipping location is saved and confirmed first.");
  }
}

function downloadWTN(bookingRef){
  window.open(`/api/bookings/${bookingRef}/wtn?token=${encodeURIComponent(token)}`,"_blank");
}

document.getElementById("listingFiles").addEventListener("change",e=>renderPreviews(e.target.files));
const tippingInput=document.getElementById("tippingEvidence"); if(tippingInput) tippingInput.addEventListener("change",e=>renderTippingEvidence(e.target.files));
const collectorDocsInput=document.getElementById("collectorDocs"); if(collectorDocsInput) collectorDocsInput.addEventListener("change",e=>renderCollectorDocs(e.target.files));
loadMe();
api("/api/stats").then(d=>{
  const statListings=document.getElementById("statListings");
  if(statListings) statListings.textContent=d.openListings||0;
});

function scrollHow(){
  go("dashboard");
  setTimeout(()=>document.getElementById("how-panel")?.scrollIntoView({behavior:"smooth",block:"center"}),100);
}
function refreshDashboardStats(){
  api("/api/stats").then(d=>{
    const el=document.getElementById("statActive");
    if(el) el.textContent=d.openListings||0;
  }).catch(()=>{});
}


const INSTANT_PRICES={mini:84,small:129,medium:219,large:309,xlarge:489,xxlarge:669};
let instantEstimate={loadKey:"small",price:129,files:[]};

function renderGenericPreviews(files, target){
  const grid=document.getElementById(target);
  if(!grid) return;
  grid.innerHTML="";
  Array.from(files||[]).forEach(file=>{
    const div=document.createElement("div");div.className="preview";
    if(file.type && file.type.startsWith("image/")){
      const img=document.createElement("img");img.src=URL.createObjectURL(file);div.appendChild(img);
    }
    const name=document.createElement("div");name.textContent=file.name;div.appendChild(name);grid.appendChild(div);
  });
}
function calculateInstantPrice(){
  const loadKey=document.getElementById("instantLoad").value || "small";
  const base=INSTANT_PRICES[loadKey]||129;
  instantEstimate={loadKey,price:base};
  const priceEl=document.getElementById("instantPrice");
  if(priceEl) priceEl.textContent="£"+base;
  const breakdown=document.getElementById("instantBreakdown");
  if(breakdown) breakdown.innerHTML=`<div class="break-row"><span>Estimated load</span><strong>${loadKey.toUpperCase()}</strong></div><div class="break-row"><span>Waste type</span><strong>${document.getElementById("instantWasteType").value}</strong></div><div class="break-row total"><span>Total estimate</span><strong>£${base}</strong></div>`;
  go("estimate");
}
function fakeInstantPay(){
  const pc=document.getElementById("instantPostcode").value;
  if(typeof isValidUkPostcode==="function" && !isValidUkPostcode(pc)){alert("Please enter a valid UK postcode.");return;}
  toast("Booking confirmed");
  go("tracking");
}
setTimeout(()=>{
  const instant=document.getElementById("instantFiles");
  if(instant) instant.addEventListener("change",e=>renderGenericPreviews(e.target.files,"instantPreviews"));
},200);


async function loadCollectorDashboard(){
  if(!token){go("account");return;}
  try{
    const stats=await api("/api/collector/dashboard");
    const compliance=document.getElementById("collectorComplianceBox");
    if(compliance){
      const cls=stats.complianceStatus==="approved"?"":"pending";
      compliance.innerHTML=`<div class="compliance-card ${cls}"><strong>Compliance status: ${stats.complianceStatus}</strong><p class="mini">${stats.complianceStatus==="approved"?"You are approved to bid on WRS jobs.":"Your account must be approved before you can bid."}</p></div>`;
    }
    const set=(id,val)=>{const el=document.getElementById(id); if(el) el.textContent=val;};
    set("collectorStatJobs",stats.availableJobs||0);
    set("collectorStatActive",stats.activeJobs||0);
    set("collectorStatPayout","£"+(stats.awaitingPayout||0));
    set("collectorStatCompleted",stats.completedJobs||0);
  }catch(e){console.warn(e.message)}
}
async function loadCollectorActiveJobs(){
  if(!token){go("account");return;}
  try{
    const data=await api("/api/collector/active-jobs");
    const box=document.getElementById("collectorActiveJobs");
    if(!box)return;
    box.innerHTML=(data.bookings||[]).map(b=>`<div class="booking-card">
      <strong>${b.bookingRef}</strong><span class="status">${b.status}</span>
      <p class="meta">${b.title}<br>${b.postcode||""}</p>
      <div class="price">Your bid: £${b.collectorBid||0}</div>
      <p class="meta">Payout status: ${b.payoutStatus||"not_ready"}</p>
      <div class="collector-job-actions">
        <button class="btn btn-white" onclick="showTippingForm('${b.bookingRef}')">Add Tipping</button>
        <button class="btn btn-green" onclick="completeJob('${b.bookingRef}')">Complete</button>
      </div>
      <button class="btn btn-white" style="margin-top:8px" onclick="downloadWTN('${b.bookingRef}')">Download WTN</button>
    </div>`).join("") || '<div class="card"><strong>No active jobs</strong><p class="mini">Accepted and paid jobs will appear here.</p></div>';
  }catch(e){document.getElementById("collectorActiveJobs").innerHTML='<div class="card"><strong>'+e.message+'</strong></div>'}
}
async function loadCollectorEarnings(){
  if(!token){go("account");return;}
  try{
    const data=await api("/api/collector/earnings");
    const set=(id,val)=>{const el=document.getElementById(id); if(el) el.textContent=val;};
    set("earnAwaiting","£"+(data.awaitingPayout||0));
    set("earnPaid","£"+(data.paidOut||0));
    set("earnCompleted",data.completedJobs||0);
    const list=document.getElementById("collectorPayoutList");
    if(list){
      list.innerHTML=(data.jobs||[]).map(j=>`<div class="booking-card">
        <strong>${j.bookingRef}</strong><span class="status">${j.payoutStatus||j.status}</span>
        <p class="meta">${j.title}</p>
        <div class="price">£${j.collectorBid||0}</div>
      </div>`).join("") || "";
    }
  }catch(e){console.warn(e.message)}
}
