import time
import random
import threading
import json
import queue
import jwt
from functools import wraps
from flask import Flask, Response, render_template, request, jsonify, g
from flask_sqlalchemy import SQLAlchemy
from werkzeug.security import generate_password_hash, check_password_hash

app = Flask(__name__)
app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite:///market_tracker.db"
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
app.config["SECRET_KEY"] = "super-secret-quant-key-9988!" # signature secret for JWT

db = SQLAlchemy(app)

# --- DATABASE MODELS ---
class User(db.Model):
    __tablename__ = "users"
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(80), unique=True, nullable=False, index=True)
    password_hash = db.Column(db.String(200), nullable=False)
    created_at = db.Column(db.Integer, default=lambda: int(time.time()))

class WatchlistItem(db.Model):
    __tablename__ = "watchlist_items"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    symbol = db.Column(db.String(20), nullable=False)
    created_at = db.Column(db.Integer, default=lambda: int(time.time()))

class Alert(db.Model):
    __tablename__ = "alerts"
    id = db.Column(db.String(50), primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    symbol = db.Column(db.String(20), nullable=False)
    type = db.Column(db.String(10), nullable=False) # 'above' or 'below'
    value = db.Column(db.Float, nullable=False)
    is_active = db.Column(db.Boolean, default=True, index=True)
    created_at = db.Column(db.Integer, default=lambda: int(time.time()))

class AssetHolding(db.Model):
    __tablename__ = "asset_holdings"
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    symbol = db.Column(db.String(20), nullable=False)
    quantity = db.Column(db.Float, nullable=False)
    buy_price = db.Column(db.Float, nullable=False)
    created_at = db.Column(db.Integer, default=lambda: int(time.time()))

# Create all database tables
with app.app_context():
    db.create_all()

# --- JWT UTILITIES ---
def generate_token(user_id):
    payload = {
        "user_id": user_id,
        "exp": int(time.time()) + 86400 # 24 hours validity
    }
    return jwt.encode(payload, app.config["SECRET_KEY"], algorithm="HS256")

def decode_token(token):
    try:
        payload = jwt.decode(token, app.config["SECRET_KEY"], algorithms=["HS256"])
        return payload["user_id"]
    except (jwt.ExpiredSignatureError, jwt.InvalidTokenError):
        return None

def login_required(f):
    @wraps(f)
    def decorated_function(*args, **kwargs):
        token = request.cookies.get("token")
        if not token:
            return jsonify({"error": "Unauthorized"}), 401
        user_id = decode_token(token)
        if not user_id:
            return jsonify({"error": "Session expired"}), 401
        g.user_id = user_id
        return f(*args, **kwargs)
    return decorated_function

# --- PUB/SUB BROADCASTER ---
class PubSub:
    def __init__(self):
        self.listeners = []
        self._lock = threading.Lock()

    def subscribe(self):
        q = queue.Queue(maxsize=100)
        with self._lock:
            self.listeners.append(q)
        return q

    def unsubscribe(self, q):
        with self._lock:
            if q in self.listeners:
                self.listeners.remove(q)

    def publish(self, data):
        with self._lock:
            for q in self.listeners:
                try:
                    q.put_nowait(data)
                except queue.Full:
                    try:
                        q.get_nowait()
                        q.put_nowait(data)
                    except queue.Empty:
                        pass

pubsub = PubSub()

# --- MARKET SIMULATOR ENGINE (WITH TIME FRAMES) ---
class MarketSimulator:
    def __init__(self):
        self.config = {
            "BTC/USD": {"name": "Bitcoin", "base": 65000.0, "tick": 0.5, "spread": 2.0, "decimals": 2},
            "ETH/USD": {"name": "Ethereum", "base": 3400.0, "tick": 0.1, "spread": 0.4, "decimals": 2},
            "SOL/USD": {"name": "Solana", "base": 145.0, "tick": 0.01, "spread": 0.05, "decimals": 2},
            "AAPL": {"name": "Apple Inc.", "base": 180.0, "tick": 0.01, "spread": 0.02, "decimals": 2},
            "TSLA": {"name": "Tesla Inc.", "base": 170.0, "tick": 0.01, "spread": 0.03, "decimals": 2},
            "NVDA": {"name": "NVIDIA Corp.", "base": 900.0, "tick": 0.05, "spread": 0.10, "decimals": 2},
            "MSFT": {"name": "Microsoft Corp.", "base": 420.0, "tick": 0.01, "spread": 0.03, "decimals": 2},
            "AMZN": {"name": "Amazon.com Inc.", "base": 185.0, "tick": 0.01, "spread": 0.02, "decimals": 2}
        }

        # Timeframe aggregation configurations
        self.timeframes = {
            "1H": {"res": 60, "count": 60},      # 1-minute candles
            "24H": {"res": 900, "count": 96},    # 15-minute candles
            "7D": {"res": 7200, "count": 84},    # 2-hour candles
            "30D": {"res": 86400, "count": 30}   # 1-day candles
        }

        self.prices = {}
        self.change24h = {}
        self.highs = {}
        self.lows = {}
        self.volumes = {}
        self.yesterday_close = {}
        self.trades = {}
        self.candles = {}      # self.candles[symbol][timeframe] = list of candles
        
        self.speed = 0.2
        self.speed_lock = threading.Lock()
        
        # Simulated global market metrics
        self.global_market_cap = 2320000000000.0 # $2.32 Trillion
        self.global_volume_24h = 85400000000.0    # $85.4 Billion
        self.btc_dominance = 54.2                 # 54.2%

        for symbol, cfg in self.config.items():
            base = cfg["base"]
            self.yesterday_close[symbol] = base * (1 + random.uniform(-0.02, 0.02))
            self.prices[symbol] = base
            self.highs[symbol] = base
            self.lows[symbol] = base
            self.volumes[symbol] = random.uniform(5000, 20000)
            self.trades[symbol] = []
            
            # Seed histories for all timeframes
            self.candles[symbol] = {}
            for tf, tf_cfg in self.timeframes.items():
                self.candles[symbol][tf] = self._generate_historical_candles(symbol, base, tf_cfg["res"], tf_cfg["count"])
            
            # Update metrics from the 1H timeframe history
            if self.candles[symbol]["1H"]:
                self.prices[symbol] = self.candles[symbol]["1H"][-1]["close"]
                closes = [c["close"] for c in self.candles[symbol]["1H"]]
                self.highs[symbol] = max(closes)
                self.lows[symbol] = min(closes)
                self.volumes[symbol] = sum([c["volume"] for c in self.candles[symbol]["1H"]])

    def _generate_historical_candles(self, symbol, base_price, resolution_sec, num_candles):
        candles = []
        current_time = int(time.time())
        bucket_time = (current_time // resolution_sec) * resolution_sec
        price = base_price * (1 + random.uniform(-0.04, -0.01))
        
        cfg = self.config[symbol]
        decimals = cfg["decimals"]

        for i in range(num_candles):
            c_time = bucket_time - (num_candles - i) * resolution_sec
            open_p = price
            # Larger timeframes have larger volatility adjustments
            vol = 0.0015 * (resolution_sec / 60) ** 0.3
            close_p = price * (1 + random.uniform(-vol, vol))
            high_p = max(open_p, close_p) * (1 + random.uniform(0, vol * 0.5))
            low_p = min(open_p, close_p) * (1 - random.uniform(0, vol * 0.5))
            volume = random.uniform(10, 100) * (resolution_sec / 60)
            if "USD" not in symbol:
                volume *= 10
            
            candles.append({
                "time": c_time,
                "open": round(open_p, decimals),
                "high": round(high_p, decimals),
                "low": round(low_p, decimals),
                "close": round(close_p, decimals),
                "volume": round(volume, 2)
            })
            price = close_p
        return candles

    def set_speed(self, speed_ms):
        with self.speed_lock:
            self.speed = max(0.05, min(2.0, speed_ms / 1000.0))

    def get_speed(self):
        with self.speed_lock:
            return self.speed

    def _generate_orderbook(self, symbol, price):
        cfg = self.config[symbol]
        spread = cfg["spread"]
        tick = cfg["tick"]
        decimals = cfg["decimals"]

        mid_price = price
        bids = []
        asks = []

        for i in range(10):
            bid_price = mid_price - (spread / 2) - (i * tick) - random.uniform(0, tick * 0.2)
            size = random.uniform(0.1, 5.0)
            if i == 0 or i == 3:
                size *= random.uniform(3, 7)
            bids.append([round(bid_price, decimals), round(size, 4)])

        for i in range(10):
            ask_price = mid_price + (spread / 2) + (i * tick) + random.uniform(0, tick * 0.2)
            size = random.uniform(0.1, 5.0)
            if i == 0 or i == 4:
                size *= random.uniform(3, 7)
            asks.append([round(ask_price, decimals), round(size, 4)])

        return {"bids": bids, "asks": asks}

    def update_simulation(self):
        payload_details = {}
        payload_tickers = {}

        current_time = time.time()
        now_epoch = int(current_time)

        # Update global market cap slightly with BTC direction
        btc_change_pct = 0.0
        
        # Tick updates
        for symbol, cfg in self.config.items():
            decimals = cfg["decimals"]
            trade_prob = 0.5 if "USD" in symbol else 0.3
            trade_occurred = random.random() < trade_prob

            old_price = self.prices[symbol]
            new_price = old_price
            trade_ticket = None

            if trade_occurred:
                volatility = 0.0008 if "USD" in symbol else 0.0004
                shock = 0.0
                if random.random() < 0.01:
                    shock = random.uniform(-0.015, 0.015)
                
                change_pct = random.normalvariate(0, volatility) + shock
                new_price = old_price * (1 + change_pct)
                new_price = round(max(new_price, 0.01), decimals)
                self.prices[symbol] = new_price

                if symbol == "BTC/USD":
                    btc_change_pct = change_pct

                if new_price > self.highs[symbol]:
                    self.highs[symbol] = new_price
                if new_price < self.lows[symbol]:
                    self.lows[symbol] = new_price

                trade_size = random.uniform(0.01, 2.5) if "USD" in symbol else random.uniform(5, 150)
                trade_size = round(trade_size, 4)
                side = "buy" if new_price >= old_price else "sell"
                
                trade_ticket = {
                    "time": time.strftime("%H:%M:%S", time.localtime(current_time)),
                    "price": new_price,
                    "size": trade_size,
                    "side": side
                }
                
                self.trades[symbol].insert(0, trade_ticket)
                if len(self.trades[symbol]) > 30:
                    self.trades[symbol].pop()

                self.volumes[symbol] = round(self.volumes[symbol] + trade_size, 2)

            # Update all timeframe candles
            for tf, tf_cfg in self.timeframes.items():
                res = tf_cfg["res"]
                bucket_time = (now_epoch // res) * res
                candles_list = self.candles[symbol][tf]
                
                if candles_list:
                    last_candle = candles_list[-1]
                    if last_candle["time"] == bucket_time:
                        last_candle["close"] = new_price
                        if new_price > last_candle["high"]:
                            last_candle["high"] = new_price
                        if new_price < last_candle["low"]:
                            last_candle["low"] = new_price
                        if trade_occurred and trade_ticket:
                            last_candle["volume"] = round(last_candle["volume"] + trade_ticket["size"], 2)
                    else:
                        new_candle = {
                            "time": bucket_time,
                            "open": old_price,
                            "high": max(open_p := old_price, new_price),
                            "low": min(open_p, new_price),
                            "close": new_price,
                            "volume": trade_ticket["size"] if (trade_occurred and trade_ticket) else 0.0
                        }
                        candles_list.append(new_candle)
                        if len(candles_list) > tf_cfg["count"] * 2:
                            candles_list.pop(0)

            diff = new_price - self.yesterday_close[symbol]
            self.change24h[symbol] = round((diff / self.yesterday_close[symbol]) * 100, 2)
            orderbook = self._generate_orderbook(symbol, new_price)

            payload_tickers[symbol] = {
                "name": cfg["name"],
                "price": new_price,
                "change24h": self.change24h[symbol],
                "high": self.highs[symbol],
                "low": self.lows[symbol],
                "volume": self.volumes[symbol]
            }

            payload_details[symbol] = {
                "trade": trade_ticket,
                "orderbook": orderbook,
                # Store references to all timeframe candles for client retrieval
                "candles": {tf: self.candles[symbol][tf][-1] for tf in self.timeframes.keys()}
            }

        # Adjust global cap
        self.global_market_cap = round(self.global_market_cap * (1 + btc_change_pct * 0.8), 2)
        self.global_volume_24h = round(self.global_volume_24h * (1 + random.uniform(-0.001, 0.001)), 2)
        self.btc_dominance = round(self.btc_dominance + random.uniform(-0.02, 0.02), 2)

        return {
            "tickers": payload_tickers,
            "details": payload_details,
            "global": {
                "market_cap": self.global_market_cap,
                "volume_24h": self.global_volume_24h,
                "btc_dominance": self.btc_dominance
            }
        }

    def start_loop(self):
        def loop():
            while True:
                data = self.update_simulation()
                pubsub.publish(data)
                time.sleep(self.get_speed())
        
        thread = threading.Thread(target=loop, daemon=True)
        thread.start()

simulator = MarketSimulator()
simulator.start_loop()

# --- FLASK AUTH & REST ROUTES ---

@app.route('/')
def index():
    return render_template('index.html')

@app.route('/api/auth/register', methods=['POST'])
def auth_register():
    data = request.get_json() or {}
    username = data.get("username", "").strip()
    password = data.get("password", "")

    if not username or not password:
        return jsonify({"error": "Username and password required"}), 400

    with app.app_context():
        user_exists = User.query.filter_by(username=username).first()
        if user_exists:
            return jsonify({"error": "Username already exists"}), 400

        user = User(username=username, password_hash=generate_password_hash(password))
        db.session.add(user)
        db.session.commit()
        
        # Seed standard mock watchlist items for new user
        for sym in ["BTC/USD", "ETH/USD", "AAPL", "TSLA"]:
            item = WatchlistItem(user_id=user.id, symbol=sym)
            db.session.add(item)
        db.session.commit()

        # Seed standard alert
        alert = Alert(id=f"alert-{int(time.time() * 1000)}-1", user_id=user.id, symbol="BTC/USD", type="above", value=75000.0)
        db.session.add(alert)
        
        # Seed standard holding
        holding = AssetHolding(user_id=user.id, symbol="BTC/USD", quantity=0.5, buy_price=61200.0)
        db.session.add(holding)
        db.session.commit()

        token = generate_token(user.id)
        resp = jsonify({"success": True, "username": user.username})
        resp.set_cookie('token', token, httponly=True, samesite='Lax', max_age=86400)
        return resp

@app.route('/api/auth/login', methods=['POST'])
def auth_login():
    data = request.get_json() or {}
    username = data.get("username", "").strip()
    password = data.get("password", "")

    if not username or not password:
        return jsonify({"error": "Username and password required"}), 400

    user = User.query.filter_by(username=username).first()
    if not user or not check_password_hash(user.password_hash, password):
        return jsonify({"error": "Invalid username or password"}), 401

    token = generate_token(user.id)
    resp = jsonify({"success": True, "username": user.username})
    resp.set_cookie('token', token, httponly=True, samesite='Lax', max_age=86400)
    return resp

@app.route('/api/auth/logout', methods=['POST'])
def auth_logout():
    resp = jsonify({"success": True})
    resp.delete_cookie('token')
    return resp

@app.route('/api/auth/me', methods=['GET'])
def auth_me():
    token = request.cookies.get("token")
    if not token:
        return jsonify({"authenticated": False})
    user_id = decode_token(token)
    if not user_id:
        return jsonify({"authenticated": False})
    
    user = User.query.get(user_id)
    if not user:
        return jsonify({"authenticated": False})
    return jsonify({"authenticated": True, "username": user.username})

# --- WATCHLIST CRUD ---
@app.route('/api/watchlist', methods=['GET', 'POST'])
@login_required
def watchlist_manage():
    if request.method == 'POST':
        data = request.get_json() or {}
        symbol = data.get("symbol")
        if not symbol or symbol not in simulator.config:
            return jsonify({"error": "Invalid symbol"}), 400
        
        exists = WatchlistItem.query.filter_by(user_id=g.user_id, symbol=symbol).first()
        if exists:
            return jsonify({"success": True}) # already exists

        item = WatchlistItem(user_id=g.user_id, symbol=symbol)
        db.session.add(item)
        db.session.commit()
        return jsonify({"success": True})
    else:
        items = WatchlistItem.query.filter_by(user_id=g.user_id).all()
        return jsonify([i.symbol for i in items])

@app.route('/api/watchlist/<symbol>', methods=['DELETE'])
@login_required
def watchlist_delete(symbol):
    item = WatchlistItem.query.filter_by(user_id=g.user_id, symbol=symbol).first()
    if item:
        db.session.delete(item)
        db.session.commit()
    return jsonify({"success": True})

# --- PRICE ALERTS CRUD ---
@app.route('/api/alerts', methods=['GET', 'POST'])
@login_required
def alerts_manage():
    if request.method == 'POST':
        data = request.get_json() or {}
        symbol = data.get("symbol")
        alert_type = data.get("type")
        value = data.get("value")

        if not symbol or symbol not in simulator.config or alert_type not in ["above", "below"] or value is None:
            return jsonify({"error": "Invalid fields"}), 400

        alert_id = f"alert-{int(time.time() * 1000)}-{random.randint(1000, 9999)}"
        alert = Alert(id=alert_id, user_id=g.user_id, symbol=symbol, type=alert_type, value=float(value))
        db.session.add(alert)
        db.session.commit()
        return jsonify({"success": True, "id": alert_id})
    else:
        alerts = Alert.query.filter_by(user_id=g.user_id, is_active=True).all()
        return jsonify([{
            "id": a.id,
            "symbol": a.symbol,
            "type": a.type,
            "value": a.value
        } for a in alerts])

@app.route('/api/alerts/<alert_id>', methods=['DELETE'])
@login_required
def alert_delete(alert_id):
    alert = Alert.query.filter_by(user_id=g.user_id, id=alert_id).first()
    if alert:
        db.session.delete(alert)
        db.session.commit()
    return jsonify({"success": True})

# --- PORTFOLIO HOLDINGS CRUD ---
@app.route('/api/portfolio', methods=['GET', 'POST'])
@login_required
def portfolio_manage():
    if request.method == 'POST':
        data = request.get_json() or {}
        symbol = data.get("symbol")
        quantity = data.get("quantity")
        buy_price = data.get("buy_price")

        if not symbol or symbol not in simulator.config or quantity is None or buy_price is None:
            return jsonify({"error": "Invalid holdings input"}), 400

        # Create or aggregate existing asset holdings
        holding = AssetHolding.query.filter_by(user_id=g.user_id, symbol=symbol).first()
        if holding:
            # Average buy price formula
            total_qty = holding.quantity + float(quantity)
            if total_qty <= 0:
                db.session.delete(holding)
            else:
                total_cost = (holding.quantity * holding.buy_price) + (float(quantity) * float(buy_price))
                holding.buy_price = round(total_cost / total_qty, 4)
                holding.quantity = total_qty
        else:
            if float(quantity) > 0:
                holding = AssetHolding(user_id=g.user_id, symbol=symbol, quantity=float(quantity), buy_price=float(buy_price))
                db.session.add(holding)
        
        db.session.commit()
        return jsonify({"success": True})
    else:
        holdings = AssetHolding.query.filter_by(user_id=g.user_id).all()
        
        # Calculate real-time metrics
        holdings_list = []
        total_value = 0.0
        total_cost = 0.0
        total_pnl = 0.0
        
        for h in holdings:
            current_price = simulator.prices[h.symbol]
            cost = h.quantity * h.buy_price
            val = h.quantity * current_price
            pnl = val - cost
            pnl_pct = ((current_price - h.buy_price) / h.buy_price * 100) if h.buy_price else 0.0

            total_value += val
            total_cost += cost
            total_pnl += pnl

            holdings_list.append({
                "id": h.id,
                "symbol": h.symbol,
                "name": simulator.config[h.symbol]["name"],
                "quantity": h.quantity,
                "buy_price": h.buy_price,
                "current_price": current_price,
                "value": round(val, 2),
                "pnl": round(pnl, 2),
                "pnl_pct": round(pnl_pct, 2)
            })

        total_pnl_pct = ((total_value - total_cost) / total_cost * 100) if total_cost else 0.0

        return jsonify({
            "holdings": holdings_list,
            "summary": {
                "total_value": round(total_value, 2),
                "total_cost": round(total_cost, 2),
                "total_pnl": round(total_pnl, 2),
                "total_pnl_pct": round(total_pnl_pct, 2)
            }
        })

@app.route('/api/portfolio/<int:holding_id>', methods=['DELETE'])
@login_required
def portfolio_delete(holding_id):
    holding = AssetHolding.query.filter_by(user_id=g.user_id, id=holding_id).first()
    if holding:
        db.session.delete(holding)
        db.session.commit()
    return jsonify({"success": True})

# --- DATA HISTORIES ---
@app.route('/api/history')
def get_history():
    symbol = request.args.get('symbol', 'BTC/USD')
    timeframe = request.args.get('timeframe', '1H')

    if symbol not in simulator.candles:
        return jsonify({"error": "Symbol not found"}), 404
    if timeframe not in simulator.timeframes:
        return jsonify({"error": "Timeframe not found"}), 404

    return jsonify(simulator.candles[symbol][timeframe])

@app.route('/api/tickers')
def get_tickers():
    return jsonify(simulator.prices)

@app.route('/api/settings', methods=['POST'])
def update_settings():
    data = request.get_json() or {}
    speed_ms = data.get('speed')
    if not speed_ms or not isinstance(speed_ms, (int, float)):
        return jsonify({"error": "Invalid speed"}), 400
    simulator.set_speed(speed_ms)
    return jsonify({"success": True, "speed_sec": simulator.get_speed()})

# --- SSE MULTIPLEXED LIVE STREAM ---
@app.route('/api/stream')
def sse_stream():
    symbol = request.args.get('symbol', 'BTC/USD')
    timeframe = request.args.get('timeframe', '1H')
    if timeframe not in simulator.timeframes:
        timeframe = "1H"

    # Authenticate token if present
    token = request.cookies.get("token")
    user_id = decode_token(token) if token else None

    def event_generator():
        q = pubsub.subscribe()
        try:
            yield f"event: connect\ndata: {json.dumps({'status': 'connected', 'symbol': symbol, 'timeframe': timeframe, 'authenticated': user_id is not None})}\n\n"
            
            while True:
                data = q.get()
                tickers = data["tickers"]
                details = data["details"].get(symbol, {})
                
                # Fetch specific timeframe candle
                candle = details.get("candles", {}).get(timeframe) if "candles" in details else None
                
                # Dynamic User-Specific calculations
                triggered_alerts = []
                portfolio_summary = None

                if user_id:
                    with app.app_context():
                        # 1. Process active user alerts (limit check overhead)
                        user_alerts = Alert.query.filter_by(user_id=user_id, symbol=symbol, is_active=True).all()
                        for alert in user_alerts:
                            price = tickers[symbol]["price"]
                            triggered = False
                            if alert.type == "above" and price >= alert.value:
                                triggered = True
                            elif alert.type == "below" and price <= alert.value:
                                triggered = True
                            
                            if triggered:
                                alert.is_active = False
                                db.session.commit()
                                triggered_alerts.append({
                                    "id": alert.id,
                                    "symbol": alert.symbol,
                                    "type": alert.type,
                                    "value": alert.value,
                                    "trigger_price": price
                                })

                        # 2. Recalculate portfolio valuation for real-time dashboard P&L updates
                        holdings = AssetHolding.query.filter_by(user_id=user_id).all()
                        if holdings:
                            total_value = 0.0
                            total_cost = 0.0
                            for h in holdings:
                                total_value += h.quantity * tickers.get(h.symbol, {}).get("price", simulator.prices[h.symbol])
                                total_cost += h.quantity * h.buy_price
                            
                            portfolio_summary = {
                                "value": round(total_value, 2),
                                "pnl": round(total_value - total_cost, 2),
                                "pnl_pct": round(((total_value - total_cost) / total_cost * 100), 2) if total_cost else 0.0
                            }

                # Construct optimized SSE payload
                client_payload = {
                    "tickers": tickers,
                    "global": data["global"],
                    "detail": {
                        "trade": details.get("trade"),
                        "orderbook": details.get("orderbook"),
                        "candle": candle
                    },
                    "triggered_alerts": triggered_alerts,
                    "portfolio_summary": portfolio_summary,
                    "server_time": int(time.time() * 1000)
                }
                
                yield f"data: {json.dumps(client_payload)}\n\n"
        except GeneratorExit:
            pass
        finally:
            pubsub.unsubscribe(q)

    return Response(event_generator(), mimetype='text/event-stream')

if __name__ == '__main__':
    app.run(host='127.0.0.1', port=5000, threaded=True, debug=False)
