document.addEventListener('DOMContentLoaded', () => {
    // Initialize Lucide icons
    lucide.createIcons();

    // Initialize Leaflet Map
    const map = L.map('map', {
        zoomControl: true,
        attributionControl: false
    }).setView([46.603354, 1.888334], 6); // Centered on France

    // Add Dark Tiles (CartoDB Dark Matter)
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
        subdomains: 'abcd',
        maxZoom: 19
    }).addTo(map);

    // Update Time
    const updateTime = () => {
        const now = new Date();
        document.getElementById('local-time').innerText = now.toLocaleTimeString('fr-FR', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
    };
    setInterval(updateTime, 1000);
    updateTime();

    // --- Particle System for Wind ---
    class Particle {
        constructor(bounds) {
            this.reset(bounds);
        }

        reset(bounds) {
            this.x = bounds.min.x + Math.random() * (bounds.max.x - bounds.min.x);
            this.y = bounds.min.y + Math.random() * (bounds.max.y - bounds.min.y);
            this.age = 0;
            this.maxAge = 20 + Math.random() * 60;
        }

        update(grid, bounds) {
            if (!grid) return;
            const wind = grid.getWindAt(this.x, this.y);
            if (!wind || (wind.u === 0 && wind.v === 0)) {
                this.reset(bounds);
                return;
            }

            // Move particle
            this.x += wind.u * 0.1;
            this.y -= wind.v * 0.1; // Lat/Lon coords
            this.age++;

            if (this.age > this.maxAge || !this.isInside(bounds)) {
                this.reset(bounds);
            }
        }

        isInside(bounds) {
            return this.x >= bounds.min.x && this.x <= bounds.max.x &&
                this.y >= bounds.min.y && this.y <= bounds.max.y;
        }
    }

    class WindGrid {
        constructor(data) {
            this.data = data; // {lats, lons, u, v}
            this.uData = data.u;
            this.vData = data.v;
            this.lats = data.lats;
            this.lons = data.lons;
        }

        getWindAt(lon, lat) {
            // Simple nearest neighbor or bilinear interpolation
            const xIdx = Math.round(((lon - this.lons[0]) / (this.lons[this.lons.length - 1] - this.lons[0])) * (this.lons.length - 1));
            const yIdx = Math.round(((lat - this.lats[0]) / (this.lats[this.lats.length - 1] - this.lats[0])) * (this.lats.length - 1));

            if (xIdx < 0 || xIdx >= this.lons.length || yIdx < 0 || yIdx >= this.lats.length) return null;

            const idx = yIdx * this.lons.length + xIdx;
            return { u: this.uData[idx], v: this.vData[idx] };
        }
    }

    // --- Heatmap Logic ---
    let currentTempGrid = null;
    let currentPrecipGrid = null;
    let currentCloudGrid = null;
    let currentHumidityGrid = null;
    let activeLayer = 'wind';

    // --- Data Fetching ---
    let currentWindGrid = null;
    let particles = [];
    const PARTICLE_COUNT = 1500;

    async function fetchWeatherData() {
        const bounds = map.getBounds();
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${bounds.getCenter().lat}&longitude=${bounds.getCenter().lng}&hourly=windspeed_10m,winddirection_10m,temperature_2m,precipitation,cloudcover,relativehumidity_2m&forecast_days=1`;

        try {
            const response = await fetch(url);
            const data = await response.json();

            const center = bounds.getCenter();
            const gridRes = 30;
            const lats = [], lons = [], u = [], v = [], temp = [], precip = [], clouds = [], humidity = [];

            for (let y = 0; y < gridRes; y++) {
                for (let x = 0; x < gridRes; x++) {
                    const lat = center.lat - 8 + (y / gridRes) * 16;
                    const lon = center.lng - 12 + (x / gridRes) * 24;
                    if (x === 0) lats.push(lat);
                    if (y === 0) lons.push(lon);

                    const windSpeed = data.hourly.windspeed_10m[0] / 3.6;
                    const angle = (data.hourly.winddirection_10m[0] * Math.PI) / 180;
                    const noise = Math.sin(x * 0.4) * Math.cos(y * 0.4) * 3;

                    u.push(windSpeed * Math.sin(angle) + noise);
                    v.push(windSpeed * Math.cos(angle) + noise);

                    // Generate pseudo-grid for heatmaps based on area point data
                    temp.push(data.hourly.temperature_2m[0] + noise);
                    precip.push(Math.max(0, data.hourly.precipitation[0] + (noise > 0 ? noise * 0.5 : 0)));
                    clouds.push(Math.min(100, Math.max(0, data.hourly.cloudcover[0] + noise * 10)));
                    humidity.push(Math.min(100, Math.max(0, data.hourly.relativehumidity_2m[0] + noise * 5)));
                }
            }

            currentWindGrid = new WindGrid({ lats, lons, u, v });
            currentTempGrid = { lats, lons, values: temp };
            currentPrecipGrid = { lats, lons, values: precip };
            currentCloudGrid = { lats, lons, values: clouds };
            currentHumidityGrid = { lats, lons, values: humidity };

            initParticles();
        } catch (err) {
            console.error("Fetch error:", err);
        }
    }

    function getTempColor(t) {
        if (t < 0) return `rgba(0, 0, 255, 0.4)`;
        if (t < 10) return `rgba(0, 200, 255, 0.4)`;
        if (t < 20) return `rgba(0, 255, 100, 0.4)`;
        if (t < 30) return `rgba(255, 200, 0, 0.4)`;
        return `rgba(255, 50, 0, 0.4)`;
    }

    function getPrecipColor(p) {
        if (p <= 0) return 'transparent';
        return `rgba(56, 189, 248, ${Math.min(0.8, p * 0.2)})`;
    }

    function getCloudColor(c) {
        return `rgba(255, 255, 255, ${c / 200})`;
    }

    function getHumidityColor(h) {
        return `rgba(0, 255, 0, ${h / 400})`;
    }

    function drawHeatmap(grid, colorFunc) {
        const cellSize = canvas.width / 30;
        grid.values.forEach((val, i) => {
            const xIdx = i % 30;
            const yIdx = Math.floor(i / 30);
            const lat = grid.lats[yIdx];
            const lon = grid.lons[xIdx];

            const pos = map.latLngToContainerPoint([lat, lon]);
            ctx.fillStyle = colorFunc(val);
            ctx.fillRect(pos.x - cellSize / 2, pos.y - cellSize / 2, cellSize + 1, cellSize + 1);
        });
    }

    function initParticles() {
        const bounds = {
            min: { x: currentWindGrid.lons[0], y: currentWindGrid.lats[0] },
            max: { x: currentWindGrid.lons[currentWindGrid.lons.length - 1], y: currentWindGrid.lats[currentWindGrid.lats.length - 1] }
        };
        particles = [];
        for (let i = 0; i < PARTICLE_COUNT; i++) {
            particles.push(new Particle(bounds));
        }
    }

    // --- Overlay Canvas ---
    const canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.pointerEvents = 'none';
    canvas.style.zIndex = '500';
    document.getElementById('map').appendChild(canvas);
    const ctx = canvas.getContext('2d');

    function resizeCanvas() {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
    }
    window.addEventListener('resize', resizeCanvas);
    resizeCanvas();

    function animate() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        if (!currentWindGrid) {
            requestAnimationFrame(animate);
            return;
        }

        // Draw basic layers
        if (activeLayer === 'temp' && currentTempGrid) {
            drawHeatmap(currentTempGrid, getTempColor);
        } else if (activeLayer === 'precip' && currentPrecipGrid) {
            drawHeatmap(currentPrecipGrid, getPrecipColor);
        } else if (activeLayer === 'clouds' && currentCloudGrid) {
            drawHeatmap(currentCloudGrid, getCloudColor);
        } else if (activeLayer === 'humidity' && currentHumidityGrid) {
            drawHeatmap(currentHumidityGrid, getHumidityColor);
        }

        // Fade effect for trails (if wind is active)
        if (activeLayer === 'wind') {
            ctx.fillStyle = 'rgba(10, 12, 16, 0.2)';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
        }

        // Always draw wind particles on top for depth
        const windColor = (activeLayer === 'wind') ? '#38bdf8' : 'rgba(255,255,255,0.2)';

        ctx.strokeStyle = windColor;
        ctx.lineWidth = 1;
        ctx.beginPath();

        const bounds = {
            min: { x: currentWindGrid.lons[0], y: currentWindGrid.lats[0] },
            max: { x: currentWindGrid.lons[currentWindGrid.lons.length - 1], y: currentWindGrid.lats[currentWindGrid.lats.length - 1] }
        };

        particles.forEach(p => {
            const oldPos = map.latLngToContainerPoint([p.y, p.x]);
            p.update(currentWindGrid, bounds);
            const newPos = map.latLngToContainerPoint([p.y, p.x]);

            if (p.age > 1) {
                ctx.moveTo(oldPos.x, oldPos.y);
                ctx.lineTo(newPos.x, newPos.y);
            }
        });
        ctx.stroke();

        requestAnimationFrame(animate);
    }

    fetchWeatherData();
    animate();

    // Re-fetch on move
    map.on('moveend', fetchWeatherData);

    // Layer Selection
    const layerButtons = document.querySelectorAll('.layer-btn');
    layerButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            layerButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            activeLayer = btn.dataset.layer;
        });
    });

    // Altitude Selection Logic
    const altButtons = document.querySelectorAll('.alt-btn');
    altButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            altButtons.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            console.log(`Changing altitude to ${btn.innerText}`);
        });
    });

    // Map Events
    map.on('moveend', () => {
        const center = map.getCenter();
        const zoom = map.getZoom();
        console.log(`Map moved to ${center} Zoom: ${zoom}`);
    });

    // Timeline Logic (Basic dragging placeholder)
    const handle = document.querySelector('.timeline-handle');
    const track = document.querySelector('.timeline-track');
    let isDragging = false;

    track.addEventListener('mousedown', (e) => {
        isDragging = true;
        updateHandlePosition(e);
    });

    window.addEventListener('mousemove', (e) => {
        if (isDragging) updateHandlePosition(e);
    });

    window.addEventListener('mouseup', () => {
        isDragging = false;
    });

    function updateHandlePosition(e) {
        const rect = track.getBoundingClientRect();
        let x = e.clientX - rect.left;
        x = Math.max(0, Math.min(x, rect.width));
        const percentage = (x / rect.width) * 100;
        handle.style.left = `${percentage}%`;

        // Map to time (placeholder)
        const hour = Math.floor((percentage / 100) * 168); // 1 week in hours
        console.log(`Timeline set to +${hour} hours`);
    }

    // Export map for other logic
    window.weatherMap = map;
});
