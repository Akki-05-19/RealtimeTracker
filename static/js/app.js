/* ----------------------------------------------------
   QUANTEDGE CORE CONTROLLER
   High-Frequency real-time updates and charting
   ---------------------------------------------------- */

document.addEventListener("DOMContentLoaded", () => {
  // --- APPLICATION STATE ---
  let activeSymbol = "BTC/USD";
  let activeChartType = "candle"; // 'candle' or 'line'
  let activeTimeframe = "1H";     // '1H', '24H', '7D', '30D'
  let tickersData = {};
  let sseSource = null;
  let chart = null;
  let candleSeries = null;
  let lineSeries = null;
  
  // Auth state
  let isAuthenticated = false;
  let currentUsername = "";
  
  // Performance metrics tracking
  let eventCount = 0;
  let lastFpsTime = performance.now();
  let frameCount = 0;
  let currentFps = 0;
  let latencyHistory = [];
  
  // Throttle Render Scheduler State
  let renderPending = false;
  let latestSsePayload = null;
  
  // SSE connection backoff state
  let reconnectAttempts = 0;
  let reconnectTimer = null;
  const maxReconnectAttempts = 8;
  
  // DOM Elements
  const speedSlider = document.getElementById("speed-slider");
  const speedDisplay = document.getElementById("speed-display");
  const connectionBadge = document.getElementById("connection-badge");
  const connectionText = document.getElementById("connection-text");
  const statPing = document.getElementById("stat-ping");
  const statRate = document.getElementById("stat-rate");
  
  const activeAlertsList = document.getElementById("active-alerts-list");
  const alertSymbolLabel = document.getElementById("alert-symbol-label");
  const alertForm = document.getElementById("alert-form");
  const alertValueInput = document.getElementById("alert-value");
  const alertTypeSelect = document.getElementById("alert-type");
  const notificationBtn = document.getElementById("alert-permission-btn");
  const themeToggleBtn = document.getElementById("theme-toggle-btn");
  
  const watchlistContainer = document.getElementById("watchlist-container");
  const watchlistCountBadge = document.getElementById("watchlist-count");
  const searchInput = document.getElementById("symbol-search");
  
  // Active asset info elements
  const assetBadge = document.getElementById("active-asset-badge");
  const assetName = document.getElementById("active-asset-name");
  const assetSymbol = document.getElementById("active-asset-symbol");
  const assetPrice = document.getElementById("active-asset-price");
  const assetChangeVal = document.getElementById("active-asset-change-val");
  const assetChangePct = document.getElementById("active-asset-change-pct");
  const assetHigh = document.getElementById("active-asset-high");
  const assetLow = document.getElementById("active-asset-low");
  const assetVolume = document.getElementById("active-asset-volume");
  
  const tradesBody = document.getElementById("trades-body");
  
  const obAsks = document.getElementById("orderbook-asks");
  const obBids = document.getElementById("orderbook-bids");
  const obMidPrice = document.getElementById("ob-mid-price");
  const obMidDirection = document.getElementById("ob-mid-direction");
  const obSpread = document.getElementById("ob-spread");
  const obSpreadPct = document.getElementById("ob-spread-pct");
  
  const perfFps = document.getElementById("perf-fps");
  const perfLatency = document.getElementById("perf-latency");
  const perfEventCount = document.getElementById("perf-eventcount");
  const fpsBar = document.getElementById("fps-bar");
  const latencyBar = document.getElementById("latency-bar");

  // Global metrics elements
  const globCap = document.getElementById("glob-cap");
  const globVol = document.getElementById("glob-vol");
  const globDom = document.getElementById("glob-dom");

  // Auth Dialog and elements
  const authDialog = document.getElementById("auth-dialog");
  const closeAuthDialogBtn = document.getElementById("close-auth-dialog-btn");
  const authStateBtn = document.getElementById("auth-state-btn");
  const authStateText = document.getElementById("auth-state-text");
  const authTabLogin = document.getElementById("auth-tab-login");
  const authTabRegister = document.getElementById("auth-tab-register");
  const loginForm = document.getElementById("login-form");
  const registerForm = document.getElementById("register-form");
  const loginError = document.getElementById("login-error");
  const registerError = document.getElementById("register-error");

  // View toggle tabs
  const viewTabMarket = document.getElementById("view-tab-market");
  const viewTabPortfolio = document.getElementById("view-tab-portfolio");
  const marketViewContent = document.getElementById("market-view-content");
  const portfolioViewContent = document.getElementById("portfolio-view-content");

  // Portfolio elements
  const portTotalVal = document.getElementById("port-total-val");
  const portTotalPnl = document.getElementById("port-total-pnl");
  const portTotalPnlPct = document.getElementById("port-total-pnl-pct");
  const portfolioAddForm = document.getElementById("portfolio-add-form");
  const portfolioListBody = document.getElementById("portfolio-list-body");

  // Reconnection overlay
  const connectionLostOverlay = document.getElementById("connection-lost-overlay");
  const reconnectAttemptTxt = document.getElementById("reconnect-attempt-txt");

  // Initialize Lucide Icons
  lucide.createIcons();

  // --- HELPER: DEBOUNCER ---
  function debounce(func, wait) {
    let timeout;
    return function(...args) {
      clearTimeout(timeout);
      timeout = setTimeout(() => func.apply(this, args), wait);
    };
  }

  // --- THEME MANAGEMENT ---
  function updateThemeToggleButton(theme) {
    const icon = themeToggleBtn.querySelector("i");
    if (theme === "dark") {
      icon.setAttribute("data-lucide", "sun");
      themeToggleBtn.title = "Toggle Light Mode";
    } else {
      icon.setAttribute("data-lucide", "moon");
      themeToggleBtn.title = "Toggle Dark Mode";
    }
    lucide.createIcons({ attrs: { class: "lucide" } });
  }
  
  themeToggleBtn.addEventListener("click", () => {
    const currentTheme = document.documentElement.getAttribute("data-theme") || "dark";
    const newTheme = currentTheme === "dark" ? "light" : "dark";
    
    document.documentElement.setAttribute("data-theme", newTheme);
    localStorage.setItem("color-scheme", newTheme);
    document.querySelector('meta[name="color-scheme"]').content = newTheme === "dark" ? "dark" : "light";
    
    updateThemeToggleButton(newTheme);
    
    if (chart) {
      const isDark = newTheme === "dark";
      chart.applyOptions({
        layout: {
          background: { color: isDark ? 'transparent' : '#ffffff' },
          textColor: isDark ? 'hsl(215, 15%, 72%)' : 'hsl(222, 12%, 35%)',
        },
        grid: {
          vertLines: { color: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(0, 0, 0, 0.03)' },
          horzLines: { color: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(0, 0, 0, 0.03)' },
        }
      });
    }
  });
  
  updateThemeToggleButton(document.documentElement.getAttribute("data-theme") || "dark");

  // --- TRADINGVIEW LIGHTWEIGHT CHARTS SETUP ---
  function initChart() {
    const container = document.getElementById("chart-container");
    container.innerHTML = "";
    
    const isDark = document.documentElement.getAttribute("data-theme") !== "light";
    
    chart = LightweightCharts.createChart(container, {
      width: container.clientWidth,
      height: container.clientHeight || 280,
      layout: {
        background: { color: isDark ? 'transparent' : '#ffffff' },
        textColor: isDark ? 'hsl(215, 15%, 72%)' : 'hsl(222, 12%, 35%)',
        fontFamily: "'Outfit', sans-serif",
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(0, 0, 0, 0.03)' },
        horzLines: { color: isDark ? 'rgba(255, 255, 255, 0.03)' : 'rgba(0, 0, 0, 0.03)' },
      },
      crosshair: {
        mode: LightweightCharts.CrosshairMode.Normal,
      },
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)',
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)',
      }
    });

    candleSeries = chart.addCandlestickSeries({
      upColor: 'rgb(16, 185, 129)',
      downColor: 'rgb(239, 68, 68)',
      borderUpColor: 'rgb(16, 185, 129)',
      borderDownColor: 'rgb(239, 68, 68)',
      wickUpColor: 'rgb(16, 185, 129)',
      wickDownColor: 'rgb(239, 68, 68)',
    });

    lineSeries = chart.addLineSeries({
      color: 'hsl(200, 95%, 48%)',
      lineWidth: 2,
    });

    lineSeries.applyOptions({ visible: false });

    const resizeObserver = new ResizeObserver(entries => {
      if (entries.length === 0 || !chart) return;
      const { width, height } = entries[0].contentRect;
      chart.resize(width, height || 280);
    });
    resizeObserver.observe(container);
  }

  // Chart type toggles
  document.getElementById("chart-tab-candle").addEventListener("click", () => {
    document.getElementById("chart-tab-candle").classList.add("active");
    document.getElementById("chart-tab-line").classList.remove("active");
    activeChartType = "candle";
    candleSeries.applyOptions({ visible: true });
    lineSeries.applyOptions({ visible: false });
  });

  document.getElementById("chart-tab-line").addEventListener("click", () => {
    document.getElementById("chart-tab-line").classList.add("active");
    document.getElementById("chart-tab-candle").classList.remove("active");
    activeChartType = "line";
    lineSeries.applyOptions({ visible: true });
    candleSeries.applyOptions({ visible: false });
  });

  // Timeframe toggles click handler
  document.querySelectorAll(".tf-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      document.querySelectorAll(".tf-btn").forEach(b => b.classList.remove("active"));
      e.target.classList.add("active");
      activeTimeframe = e.target.getAttribute("data-tf");
      
      // Reload history and reconnect stream with new resolution
      loadHistory(activeSymbol, activeTimeframe).then(() => {
        connectSSE(activeSymbol, activeTimeframe);
      });
    });
  });

  function loadHistory(symbol, timeframe = "1H") {
    return fetch(`/api/history?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}`)
      .then(res => res.json())
      .then(data => {
        if (data.error) throw new Error(data.error);
        
        const candles = data.map(c => ({
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close
        }));
        
        const lineValues = data.map(c => ({
          time: c.time,
          value: c.close
        }));

        candleSeries.setData(candles);
        lineSeries.setData(lineValues);
        chart.timeScale().fitContent();
      })
      .catch(err => {
        console.error("Failed to load chart history:", err);
      });
  }

  // --- SCHEDULER: REQUESTANIMATIONFRAME THROTTLED DRAW ---
  function scheduleRender(payload) {
    latestSsePayload = payload;
    if (!renderPending) {
      renderPending = true;
      requestAnimationFrame(runRenderCycle);
    }
  }

  function runRenderCycle() {
    renderPending = false;
    if (!latestSsePayload) return;

    const payload = latestSsePayload;
    
    // 1. Update watchlist layout
    tickersData = payload.tickers;
    renderWatchlist();

    // 2. Update global stats header
    if (payload.global) {
      globCap.textContent = `$${(payload.global.market_cap / 1.0e12).toFixed(2)}T`;
      globVol.textContent = `$${(payload.global.volume_24h / 1.0e9).toFixed(2)}B`;
      globDom.textContent = `${payload.global.btc_dominance.toFixed(1)}%`;
    }

    // 3. Update main asset details
    updateActiveAssetDetails(activeSymbol);

    // 4. Update order book & trade ticks from detailed fields
    if (payload.detail) {
      updateOrderbook(payload.detail.orderbook);
      
      if (payload.detail.trade) {
        appendRecentTrade(payload.detail.trade);
      }
      
      if (payload.detail.candle) {
        updateLiveCandle(payload.detail.candle);
      }
    }

    // 5. Update user portfolio values in real-time
    if (payload.portfolio_summary) {
      updatePortfolioRealtimeMetrics(payload.portfolio_summary);
      
      // Trigger updates inside the portfolio list balances as prices tick
      updatePortfolioAssetRows();
    }

    // 6. Push alerts triggers
    if (payload.triggered_alerts && payload.triggered_alerts.length > 0) {
      payload.triggered_alerts.forEach(alert => {
        triggerAlertNotification(alert);
      });
    }

    latestSsePayload = null;
  }

  // --- CONNECTING TO SSE SOCKET CHANNELS ---
  function connectSSE(symbol, timeframe = "1H") {
    if (sseSource) {
      sseSource.close();
    }
    
    clearTimeout(reconnectTimer);

    const sseUrl = `/api/stream?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}`;
    sseSource = new EventSource(sseUrl);

    sseSource.addEventListener("connect", (e) => {
      connectionBadge.className = "connection-status status-connected";
      connectionText.textContent = "Connected";
      connectionLostOverlay.classList.add("hidden");
      reconnectAttempts = 0;
    });

    sseSource.onmessage = (e) => {
      eventCount++;
      const eventCountVal = parseInt(perfEventCount.textContent) + 1;
      perfEventCount.textContent = eventCountVal;

      try {
        const payload = JSON.parse(e.data);
        
        // Measure Latency
        const clientTime = Date.now();
        const serverTime = payload.server_time;
        const latency = Math.max(0, clientTime - serverTime);
        
        latencyHistory.push(latency);
        if (latencyHistory.length > 10) latencyHistory.shift();
        
        statPing.textContent = `${latency} ms`;
        perfLatency.textContent = latency;
        const latencyPct = Math.min(100, (latency / 500) * 100);
        latencyBar.style.width = `${latencyPct}%`;
        latencyBar.className = latency > 250 ? "progress-fill warning" : "progress-fill";

        // Dispatch updates throttled on requestAnimationFrame
        scheduleRender(payload);

      } catch (err) {
        console.error("SSE parse error:", err);
      }
    };

    sseSource.onerror = (err) => {
      console.warn("SSE stream channel interrupted. Attempting recover.");
      sseSource.close();
      connectionBadge.className = "connection-status status-disconnected";
      connectionText.textContent = "Offline";
      statPing.textContent = "-- ms";
      
      // Trigger Reconnection Overlay with Exponential Backoff
      connectionLostOverlay.classList.remove("hidden");
      triggerBackoffReconnection();
    };
  }

  function triggerBackoffReconnection() {
    reconnectAttempts++;
    if (reconnectAttempts > maxReconnectAttempts) {
      reconnectAttemptTxt.textContent = "Connection recovery failed. Try refreshing the page.";
      return;
    }

    const backoffDelay = Math.min(30000, 1000 * Math.pow(2, reconnectAttempts));
    let countdown = Math.round(backoffDelay / 1000);
    
    reconnectAttemptTxt.textContent = `Attempting to reconnect (try ${reconnectAttempts}/${maxReconnectAttempts}) in ${countdown}s...`;
    
    const interval = setInterval(() => {
      countdown--;
      if (countdown > 0) {
        reconnectAttemptTxt.textContent = `Attempting to reconnect (try ${reconnectAttempts}/${maxReconnectAttempts}) in ${countdown}s...`;
      } else {
        clearInterval(interval);
      }
    }, 1000);

    reconnectTimer = setTimeout(() => {
      clearInterval(interval);
      connectSSE(activeSymbol, activeTimeframe);
    }, backoffDelay);
  }

  // --- RENDER WATCHLIST ---
  function renderWatchlist() {
    const query = searchInput.value.toLowerCase().trim();
    const scrollPos = watchlistContainer.scrollTop;
    
    const flashStates = {};
    watchlistContainer.querySelectorAll(".watchlist-item").forEach(item => {
      const sym = item.getAttribute("data-symbol");
      const priceElem = item.querySelector(".w-price");
      if (priceElem) {
        if (priceElem.classList.contains("flash-up")) flashStates[sym] = "up";
        if (priceElem.classList.contains("flash-down")) flashStates[sym] = "down";
      }
    });

    watchlistContainer.innerHTML = "";
    let visibleCount = 0;

    Object.keys(tickersData).forEach(symbol => {
      const ticker = tickersData[symbol];
      if (query && !symbol.toLowerCase().includes(query) && !ticker.name.toLowerCase().includes(query)) {
        return;
      }
      visibleCount++;

      const isCurrentActive = symbol === activeSymbol;
      const isUp = ticker.change24h >= 0;
      const priceFormatted = formatPrice(ticker.price, symbol);
      
      const item = document.createElement("div");
      item.className = `watchlist-item ${isCurrentActive ? "active" : ""}`;
      item.setAttribute("data-symbol", symbol);
      
      let flashClass = "";
      if (flashStates[symbol]) {
        flashClass = flashStates[symbol] === "up" ? "flash-up" : "flash-down";
      }

      item.innerHTML = `
        <div class="w-badge">${symbol.split("/")[0]}</div>
        <div class="w-meta">
          <span class="w-symbol">${symbol}</span>
          <span class="w-name">${ticker.name}</span>
        </div>
        <div class="w-pricing">
          <span class="w-price ${flashClass}">${priceFormatted}</span>
          <span class="w-change ${isUp ? "up" : "down"}">${isUp ? "+" : ""}${ticker.change24h.toFixed(2)}%</span>
        </div>
      `;

      item.addEventListener("click", () => {
        if (activeSymbol === symbol) return;
        changeActiveSymbol(symbol);
      });

      watchlistContainer.appendChild(item);
    });

    watchlistCountBadge.textContent = `${visibleCount} Asset${visibleCount === 1 ? "" : "s"}`;
    watchlistContainer.scrollTop = scrollPos;
  }

  // Debounced search watchlist
  searchInput.addEventListener("input", debounce(renderWatchlist, 150));

  // Switch active tracker coin
  function changeActiveSymbol(symbol) {
    activeSymbol = symbol;
    alertSymbolLabel.textContent = symbol;
    
    tradesBody.innerHTML = '<tr class="placeholder-row"><td colspan="4">Loading trades...</td></tr>';
    obAsks.innerHTML = "";
    obBids.innerHTML = "";
    obMidPrice.textContent = "--";
    obSpread.textContent = "--";
    obSpreadPct.textContent = "--%";
    
    loadHistory(symbol, activeTimeframe).then(() => {
      connectSSE(symbol, activeTimeframe);
    });
  }

  // Update center main tickers
  function updateActiveAssetDetails(symbol) {
    const ticker = tickersData[symbol];
    if (!ticker) return;

    const baseSymbol = symbol.split("/")[0];
    assetBadge.textContent = baseSymbol;
    assetName.textContent = ticker.name;
    assetSymbol.textContent = symbol;

    const oldPriceStr = assetPrice.textContent.replace(/,/g, '');
    const oldPrice = parseFloat(oldPriceStr);
    const newPrice = ticker.price;

    assetPrice.textContent = formatPrice(newPrice, symbol);
    
    if (!isNaN(oldPrice) && oldPrice !== newPrice) {
      assetPrice.className = "asset-price";
      void assetPrice.offsetWidth;
      assetPrice.className = `asset-price ${newPrice > oldPrice ? "flash-up" : "flash-down"}`;
    }

    const changeVal = newPrice - (newPrice / (1 + ticker.change24h / 100));
    const isUp = ticker.change24h >= 0;

    assetChangeVal.className = `price-change-val ${isUp ? "up" : "down"}`;
    assetChangeVal.textContent = `${isUp ? "+" : ""}${changeVal.toFixed(2)}`;

    assetChangePct.className = `price-change-pct ${isUp ? "up" : "down"}`;
    assetChangePct.textContent = `(${isUp ? "+" : ""}${ticker.change24h.toFixed(2)}%)`;

    assetHigh.textContent = formatPrice(ticker.high, symbol);
    assetLow.textContent = formatPrice(ticker.low, symbol);
    assetVolume.textContent = formatVolume(ticker.volume);
  }

  // Renders a trades list row
  function appendRecentTrade(trade) {
    const isPlaceholder = tradesBody.querySelector(".placeholder-row");
    if (isPlaceholder) {
      tradesBody.innerHTML = "";
    }

    const row = document.createElement("tr");
    row.style.opacity = 0;
    
    row.innerHTML = `
      <td class="text-muted">${trade.time}</td>
      <td class="text-right font-mono">${formatPrice(trade.price, activeSymbol)}</td>
      <td class="text-right font-mono">${trade.size.toFixed(4)}</td>
      <td class="text-center side-${trade.side}">${trade.side.toUpperCase()}</td>
    `;
    
    tradesBody.insertBefore(row, tradesBody.firstChild);
    
    requestAnimationFrame(() => {
      row.style.transition = "opacity 0.25s ease-out";
      row.style.opacity = 1;
    });

    if (tradesBody.children.length > 20) {
      tradesBody.removeChild(tradesBody.lastChild);
    }
  }

  // Renders Orderbook
  function updateOrderbook(ob) {
    if (!ob) return;

    const bestBid = ob.bids[0][0];
    const bestAsk = ob.asks[0][0];
    const midPrice = (bestBid + bestAsk) / 2;
    const spread = bestAsk - bestBid;
    const spreadPct = (spread / midPrice) * 100;

    const prevMid = parseFloat(obMidPrice.textContent.replace(/,/g, ''));
    obMidPrice.textContent = formatPrice(midPrice, activeSymbol);
    
    if (!isNaN(prevMid) && midPrice !== prevMid) {
      obMidDirection.className = `mid-arrow ${midPrice > prevMid ? "up" : "down"}`;
      obMidDirection.innerHTML = midPrice > prevMid ? '<i data-lucide="trending-up"></i>' : '<i data-lucide="trending-down"></i>';
      lucide.createIcons({ attrs: { class: "lucide" } });
    }

    obSpread.textContent = formatPrice(spread, activeSymbol);
    obSpreadPct.textContent = `${spreadPct.toFixed(3)}%`;

    let cumulativeAskDepth = 0;
    const asksWithDepth = ob.asks.map(a => {
      cumulativeAskDepth += a[1];
      return { price: a[0], size: a[1], cumulative: cumulativeAskDepth };
    });
    
    let cumulativeBidDepth = 0;
    const bidsWithDepth = ob.bids.map(b => {
      cumulativeBidDepth += b[1];
      return { price: b[0], size: b[1], cumulative: cumulativeBidDepth };
    });

    const maxDepth = Math.max(cumulativeAskDepth, cumulativeBidDepth) || 1;

    // Asks
    obAsks.innerHTML = "";
    asksWithDepth.slice().reverse().forEach(ask => {
      const row = document.createElement("div");
      row.className = "ob-row ob-asks";
      const depthPercent = (ask.cumulative / maxDepth) * 100;
      
      row.innerHTML = `
        <span class="ob-price">${formatPrice(ask.price, activeSymbol)}</span>
        <span class="text-right">${ask.size.toFixed(4)}</span>
        <span class="text-right text-muted">${ask.cumulative.toFixed(2)}</span>
        <div class="depth-bar" style="width: ${depthPercent}%"></div>
      `;
      
      row.addEventListener("click", () => {
        alertValueInput.value = ask.price;
      });

      obAsks.appendChild(row);
    });

    // Bids
    obBids.innerHTML = "";
    bidsWithDepth.forEach(bid => {
      const row = document.createElement("div");
      row.className = "ob-row ob-bids";
      const depthPercent = (bid.cumulative / maxDepth) * 100;
      
      row.innerHTML = `
        <span class="ob-price">${formatPrice(bid.price, activeSymbol)}</span>
        <span class="text-right">${bid.size.toFixed(4)}</span>
        <span class="text-right text-muted">${bid.cumulative.toFixed(2)}</span>
        <div class="depth-bar" style="width: ${depthPercent}%"></div>
      `;
      
      row.addEventListener("click", () => {
        alertValueInput.value = bid.price;
      });

      obBids.appendChild(row);
    });
  }

  // Update candle charts
  function updateLiveCandle(c) {
    if (!candleSeries || !lineSeries) return;
    
    candleSeries.update({
      time: c.time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close
    });

    lineSeries.update({
      time: c.time,
      value: c.close
    });
  }

  // Formatting strings
  function formatPrice(val, symbol) {
    if (val === undefined || isNaN(val)) return "--";
    const dec = symbol.includes("SOL") || symbol.includes("AAPL") || symbol.includes("TSLA") || symbol.includes("AMZN") || symbol.includes("MSFT") ? 2 : (symbol.includes("BTC") ? 1 : 2);
    return val.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function formatVolume(val) {
    if (val === undefined || isNaN(val)) return "--";
    if (val >= 1.0e6) return `${(val / 1.0e6).toFixed(2)}M`;
    if (val >= 1.0e3) return `${(val / 1.0e3).toFixed(2)}K`;
    return val.toFixed(2);
  }

  // --- SETTINGS (TICK RATE SLIDER) ---
  speedSlider.addEventListener("input", (e) => {
    const val = parseInt(e.target.value);
    speedDisplay.textContent = `${val}ms`;
  });

  speedSlider.addEventListener("change", (e) => {
    const val = parseInt(e.target.value);
    fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ speed: val })
    })
    .then(res => res.json())
    .catch(err => console.error("Error setting speed settings:", err));
  });

  // --- SYSTEM PERFORMANCE HEALTH INSTRUMENTATION (FPS, Latency, Event Count) ---
  function runPerfLoop() {
    frameCount++;
    const now = performance.now();
    
    if (now >= lastFpsTime + 1000) {
      currentFps = Math.round((frameCount * 1000) / (now - lastFpsTime));
      frameCount = 0;
      lastFpsTime = now;
      
      perfFps.textContent = currentFps;
      const fpsPct = Math.min(100, (currentFps / 60) * 100);
      fpsBar.style.width = `${fpsPct}%`;
      
      statRate.textContent = `${eventCount} Hz`;
      eventCount = 0;
    }
    
    requestAnimationFrame(runPerfLoop);
  }
  
  requestAnimationFrame(runPerfLoop);

  // --- USER AUTHENTICATION STATE ACTIONS ---

  function checkAuthStatus() {
    return fetch("/api/auth/me")
      .then(res => res.json())
      .then(data => {
        if (data.authenticated) {
          isAuthenticated = true;
          currentUsername = data.username;
          updateAuthUI(true, data.username);
          fetchActiveAlerts();
          fetchPortfolioData();
        } else {
          isAuthenticated = false;
          updateAuthUI(false);
        }
      })
      .catch(err => {
        console.error("Auth status validation failed:", err);
        updateAuthUI(false);
      });
  }

  function updateAuthUI(loggedIn, username = "") {
    if (loggedIn) {
      authStateText.textContent = username;
      authStateBtn.classList.add("success-text");
      
      // Unlock Portfolio views
      viewTabPortfolio.removeAttribute("disabled");
      viewTabPortfolio.title = "View portfolio assets";
      viewTabPortfolio.querySelector(".lock-indicator").style.display = "none";
    } else {
      authStateText.textContent = "Sign In";
      authStateBtn.classList.remove("success-text");
      
      // Lock Portfolio views
      viewTabPortfolio.setAttribute("disabled", "true");
      viewTabPortfolio.title = "Sign in to unlock portfolio tracking";
      viewTabPortfolio.querySelector(".lock-indicator").style.display = "inline-flex";
      
      // If we are looking at portfolio view, force back to market dashboard
      if (portfolioViewContent.classList.contains("active") || !portfolioViewContent.classList.contains("hidden")) {
        toggleViewTabs("market");
      }
      
      activeAlertsList.innerHTML = '<div class="no-alerts">Sign in to sync alerts</div>';
      portfolioListBody.innerHTML = '<tr><td colspan="8" class="text-center text-muted">Sign in to track assets</td></tr>';
      portTotalVal.textContent = "$0.00";
      portTotalPnl.textContent = "$0.00";
      portTotalPnlPct.textContent = "(0.00%)";
    }
  }

  // Authentication Dialog opens
  authStateBtn.addEventListener("click", () => {
    if (isAuthenticated) {
      // Log out
      fetch("/api/auth/logout", { method: "POST" })
        .then(res => res.json())
        .then(data => {
          if (data.success) {
            isAuthenticated = false;
            currentUsername = "";
            updateAuthUI(false);
            showToast("Successfully signed out", "info");
            
            // Reconnect SSE publicly
            connectSSE(activeSymbol, activeTimeframe);
          }
        })
        .catch(err => console.error("Logout failed:", err));
    } else {
      // Open modal
      loginError.classList.add("hidden");
      registerError.classList.add("hidden");
      authDialog.showModal();
    }
  });

  closeAuthDialogBtn.addEventListener("click", () => {
    authDialog.close();
  });

  // Dialog click out to close
  authDialog.addEventListener("click", (e) => {
    const rect = authDialog.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
      authDialog.close();
    }
  });

  // Auth Dialog tab triggers
  authTabLogin.addEventListener("click", () => {
    authTabLogin.classList.add("active");
    authTabRegister.classList.remove("active");
    loginForm.classList.remove("hidden");
    registerForm.classList.add("hidden");
  });

  authTabRegister.addEventListener("click", () => {
    authTabRegister.classList.add("active");
    authTabLogin.classList.remove("active");
    registerForm.classList.remove("hidden");
    loginForm.classList.add("hidden");
  });

  // Forms Submissions
  loginForm.addEventListener("submit", (e) => {
    e.preventDefault();
    loginError.classList.add("hidden");
    
    const username = document.getElementById("login-username").value;
    const password = document.getElementById("login-password").value;

    fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    })
    .then(res => {
      if (!res.ok) throw new Error("Invalid username/password");
      return res.json();
    })
    .then(data => {
      isAuthenticated = true;
      currentUsername = data.username;
      updateAuthUI(true, data.username);
      authDialog.close();
      showToast(`Welcome back, ${data.username}!`, "success");
      
      // Load resources and reconnect private SSE session
      fetchActiveAlerts();
      fetchPortfolioData();
      connectSSE(activeSymbol, activeTimeframe);
    })
    .catch(err => {
      loginError.classList.remove("hidden");
    });
  });

  registerForm.addEventListener("submit", (e) => {
    e.preventDefault();
    registerError.classList.add("hidden");
    
    const username = document.getElementById("reg-username").value;
    const password = document.getElementById("reg-password").value;

    if (password.length < 6) {
      registerError.textContent = "Password must be at least 6 characters";
      registerError.classList.remove("hidden");
      return;
    }

    fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    })
    .then(res => {
      if (!res.ok) throw new Error("Username exists or register failed");
      return res.json();
    })
    .then(data => {
      isAuthenticated = true;
      currentUsername = data.username;
      updateAuthUI(true, data.username);
      authDialog.close();
      showToast(`Account registered successfully, ${data.username}!`, "success");
      
      fetchActiveAlerts();
      fetchPortfolioData();
      connectSSE(activeSymbol, activeTimeframe);
    })
    .catch(err => {
      registerError.textContent = "Username already exists";
      registerError.classList.remove("hidden");
    });
  });

  // --- TABS VIEW SWITCHING CONTROLS ---
  function toggleViewTabs(view) {
    if (view === "market") {
      viewTabMarket.classList.add("active");
      viewTabPortfolio.classList.remove("active");
      marketViewContent.classList.remove("hidden");
      portfolioViewContent.classList.add("hidden");
    } else if (view === "portfolio" && isAuthenticated) {
      viewTabPortfolio.classList.add("active");
      viewTabMarket.classList.remove("active");
      portfolioViewContent.classList.remove("hidden");
      marketViewContent.classList.add("hidden");
      
      // Load fresh portfolio dataset
      fetchPortfolioData();
    }
  }

  viewTabMarket.addEventListener("click", () => toggleViewTabs("market"));
  viewTabPortfolio.addEventListener("click", () => toggleViewTabs("portfolio"));

  // --- MY PORTFOLIO TRANSACTIONS & DATA RENDER ---

  function fetchPortfolioData() {
    if (!isAuthenticated) return;

    fetch("/api/portfolio")
      .then(res => res.json())
      .then(data => {
        portfolioListBody.innerHTML = "";
        
        // Update summary P&L cards
        updatePortfolioRealtimeMetrics(data.summary);
        
        if (data.holdings.length === 0) {
          portfolioListBody.innerHTML = '<tr><td colspan="8" class="text-center text-muted">No portfolio holdings recorded. Record one above!</td></tr>';
          return;
        }

        data.holdings.forEach(hold => {
          const row = document.createElement("tr");
          row.setAttribute("data-symbol", hold.symbol);
          row.setAttribute("data-qty", hold.quantity);
          row.setAttribute("data-buyprice", hold.buy_price);
          
          const totalCost = hold.quantity * hold.buy_price;
          const isPnlUp = hold.pnl >= 0;

          row.innerHTML = `
            <td class="coin-cell">${hold.symbol} <span class="text-muted" style="font-size: 0.7rem; font-weight: normal;">${hold.name}</span></td>
            <td class="text-right font-mono">${hold.quantity.toFixed(4)}</td>
            <td class="text-right font-mono">${formatPrice(hold.buy_price, hold.symbol)}</td>
            <td class="text-right font-mono current-price-cell">${formatPrice(hold.current_price, hold.symbol)}</td>
            <td class="text-right font-mono">${formatPrice(totalCost, hold.symbol)}</td>
            <td class="text-right font-mono value-cell">${formatPrice(hold.value, hold.symbol)}</td>
            <td class="text-right font-mono pnl-cell ${isPnlUp ? "up" : "down"}">${isPnlUp ? "+" : ""}${formatPrice(hold.pnl, hold.symbol)} (${isPnlUp ? "+" : ""}${hold.pnl_pct.toFixed(2)}%)</td>
            <td class="text-center">
              <button class="btn-delete" data-id="${hold.id}"><i data-lucide="trash-2" size="14"></i></button>
            </td>
          `;

          row.querySelector(".btn-delete").addEventListener("click", (e) => {
            const id = e.currentTarget.getAttribute("data-id");
            deletePortfolioAsset(id);
          });

          portfolioListBody.appendChild(row);
        });
        lucide.createIcons({ attrs: { class: "lucide" } });
      })
      .catch(err => console.error("Error loading portfolio details:", err));
  }

  function updatePortfolioRealtimeMetrics(summary) {
    portTotalVal.textContent = `$${summary.total_value !== undefined ? summary.total_value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : summary.value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    
    const pnl = summary.total_pnl !== undefined ? summary.total_pnl : summary.pnl;
    const pnlPct = summary.total_pnl_pct !== undefined ? summary.total_pnl_pct : summary.pnl_pct;
    const isUp = pnl >= 0;

    portTotalPnl.textContent = `${isUp ? "+" : ""}$${pnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    portTotalPnl.className = `val font-mono ${isUp ? "up" : "down"}`;

    portTotalPnlPct.textContent = `(${isUp ? "+" : ""}${pnlPct.toFixed(2)}%)`;
    portTotalPnlPct.className = `change font-mono ${isUp ? "up" : "down"}`;
  }

  // Update current prices dynamically inside the table rows as market ticks
  function updatePortfolioAssetRows() {
    portfolioListBody.querySelectorAll("tr").forEach(row => {
      const symbol = row.getAttribute("data-symbol");
      if (!symbol || !tickersData[symbol]) return;

      const ticker = tickersData[symbol];
      const qty = parseFloat(row.getAttribute("data-qty"));
      const buyPrice = parseFloat(row.getAttribute("data-buyprice"));

      if (isNaN(qty) || isNaN(buyPrice)) return;

      const currentPrice = ticker.price;
      const totalCost = qty * buyPrice;
      const val = qty * currentPrice;
      const pnl = val - totalCost;
      const pnlPct = ((currentPrice - buyPrice) / buyPrice * 100);
      const isUp = pnl >= 0;

      // Update cells directly
      const curPriceCell = row.querySelector(".current-price-cell");
      const valCell = row.querySelector(".value-cell");
      const pnlCell = row.querySelector(".pnl-cell");

      if (curPriceCell) curPriceCell.textContent = formatPrice(currentPrice, symbol);
      if (valCell) valCell.textContent = formatPrice(val, symbol);
      if (pnlCell) {
        pnlCell.textContent = `${isUp ? "+" : ""}${formatPrice(pnl, symbol)} (${isUp ? "+" : ""}${pnlPct.toFixed(2)}%)`;
        pnlCell.className = `text-right font-mono pnl-cell ${isUp ? "up" : "down"}`;
      }
    });
  }

  // Record asset hold form submit
  portfolioAddForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const symbol = document.getElementById("port-symbol").value;
    const qty = parseFloat(document.getElementById("port-qty").value);
    const buyPrice = parseFloat(document.getElementById("port-price").value);

    if (!symbol || isNaN(qty) || isNaN(buyPrice)) return;

    fetch("/api/portfolio", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol, quantity: qty, buy_price: buyPrice })
    })
    .then(res => res.json())
    .then(data => {
      if (data.success) {
        showToast(`Holding transaction recorded for ${symbol}`, "success");
        document.getElementById("port-qty").value = "";
        document.getElementById("port-price").value = "";
        fetchPortfolioData();
        
        // Triggers SSE to recalculate portfolio totals
        connectSSE(activeSymbol, activeTimeframe);
      }
    })
    .catch(err => console.error("Failed to add portfolio holding:", err));
  });

  function deletePortfolioAsset(holdingId) {
    fetch(`/api/portfolio/${holdingId}`, { method: "DELETE" })
      .then(res => res.json())
      .then(data => {
        if (data.success) {
          showToast("Holding transaction cleared", "info");
          fetchPortfolioData();
          
          connectSSE(activeSymbol, activeTimeframe);
        }
      })
      .catch(err => console.error("Failed to delete asset:", err));
  }

  // --- PRICE ALERTS CONTROLLER ---

  notificationBtn.addEventListener("click", () => {
    if (!("Notification" in window)) {
      showToast("Browser does not support desktop notifications", "info");
      return;
    }
    
    if (Notification.permission === "granted") {
      showToast("Notifications already enabled", "info");
    } else if (Notification.permission !== "denied") {
      Notification.requestPermission().then(permission => {
        updateNotificationIcon(permission);
        if (permission === "granted") {
          showToast("Desktop notifications enabled successfully", "success");
        }
      });
    } else {
      showToast("Notifications blocked. Enable in browser settings.", "warning");
    }
  });

  function updateNotificationIcon(permission) {
    const icon = notificationBtn.querySelector("i");
    if (permission === "granted") {
      icon.setAttribute("data-lucide", "bell");
      notificationBtn.className = "icon-btn success-text";
    } else {
      icon.setAttribute("data-lucide", "bell-off");
      notificationBtn.className = "icon-btn";
    }
    lucide.createIcons({ attrs: { class: "lucide" } });
  }

  alertForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!isAuthenticated) {
      showToast("Sign in to sync price targets", "warning");
      return;
    }

    const type = alertTypeSelect.value;
    const value = parseFloat(alertValueInput.value);
    
    if (isNaN(value)) return;

    fetch("/api/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        symbol: activeSymbol,
        type: type,
        value: value
      })
    })
    .then(res => res.json())
    .then(data => {
      if (data.success) {
        showToast(`Target alert set for ${activeSymbol} at ${formatPrice(value, activeSymbol)}`, "success");
        alertValueInput.value = "";
        fetchActiveAlerts();
      }
    })
    .catch(err => console.error("Error creating target alert:", err));
  });

  function fetchActiveAlerts() {
    if (!isAuthenticated) return;

    fetch("/api/alerts")
      .then(res => res.json())
      .then(alerts => {
        activeAlertsList.innerHTML = "";
        if (alerts.length === 0) {
          activeAlertsList.innerHTML = '<div class="no-alerts">No active alerts set</div>';
          return;
        }

        alerts.forEach(alert => {
          const item = document.createElement("div");
          item.className = "alert-item";
          
          item.innerHTML = `
            <span>
              <span class="sym">${alert.symbol}</span>
              <span class="${alert.type}">${alert.type === "above" ? "above &ge;" : "below &le;"}</span>
              <span>${formatPrice(alert.value, alert.symbol)}</span>
            </span>
            <button class="alert-del-btn" data-id="${alert.id}">
              <i data-lucide="x" size="12"></i>
            </button>
          `;
          
          item.querySelector(".alert-del-btn").addEventListener("click", (e) => {
            const id = e.currentTarget.getAttribute("data-id");
            deleteAlert(id);
          });

          activeAlertsList.appendChild(item);
        });
        lucide.createIcons({ attrs: { class: "lucide" } });
      })
      .catch(err => console.error("Error loading alerts:", err));
  }

  function deleteAlert(alertId) {
    fetch(`/api/alerts/${alertId}`, { method: "DELETE" })
      .then(res => res.json())
      .then(data => {
        if (data.success) {
          fetchActiveAlerts();
        }
      })
      .catch(err => console.error("Error deleting target alert:", err));
  }

  function triggerAlertNotification(alert) {
    const direction = alert.type === "above" ? "went above" : "dropped below";
    const valueFormatted = formatPrice(alert.value, alert.symbol);
    const triggerPriceFormatted = formatPrice(alert.trigger_price, alert.symbol);
    const message = `${alert.symbol} ${direction} your target of ${valueFormatted} (Current: ${triggerPriceFormatted})`;
    
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(`QuantEdge Trigger`, {
        body: message,
      });
    }

    showToast(message, alert.type === "above" ? "above" : "below");
    fetchActiveAlerts(); // reload list
  }

  // Toast notifications drawer
  function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    
    let iconName = "bell";
    if (type === "above") iconName = "trending-up";
    if (type === "below") iconName = "trending-down";
    if (type === "success") iconName = "check-circle-2";
    if (type === "warning") iconName = "alert-triangle";
    
    toast.innerHTML = `
      <div class="toast-icon ${type}"><i data-lucide="${iconName}"></i></div>
      <div class="toast-body">
        <h4>System Notification</h4>
        <p>${message}</p>
      </div>
      <button class="toast-close"><i data-lucide="x" size="14"></i></button>
    `;

    toast.querySelector(".toast-close").addEventListener("click", () => {
      toast.remove();
    });

    container.appendChild(toast);
    lucide.createIcons({ attrs: { class: "lucide" } });

    setTimeout(() => {
      if (toast.parentNode) {
        toast.remove();
      }
    }, 5000);
  }

  if ("Notification" in window) {
    updateNotificationIcon(Notification.permission);
  }

  // --- APP STARTUP INITS ---
  initChart();
  
  // 1. Validate auth token state
  checkAuthStatus().then(() => {
    // 2. Fetch prices, render watchlist & connect SSE
    fetch("/api/tickers")
      .then(res => res.json())
      .then(tickers => {
        // Tickers are returned as a flat mapping {sym: price}
        // Map to mock objects to display loading states
        Object.keys(tickers).forEach(sym => {
          tickersData[sym] = {
            name: sym === "BTC/USD" ? "Bitcoin" : (sym === "ETH/USD" ? "Ethereum" : (sym === "SOL/USD" ? "Solana" : sym)),
            price: tickers[sym],
            change24h: 0.0,
            high: tickers[sym],
            low: tickers[sym],
            volume: 0.0
          };
        });
        
        renderWatchlist();
        changeActiveSymbol("BTC/USD");
        document.body.classList.remove("loading");
      })
      .catch(err => {
        console.error("Initial load failed:", err);
        connectSSE("BTC/USD", "1H");
        document.body.classList.remove("loading");
      });
  });
});
