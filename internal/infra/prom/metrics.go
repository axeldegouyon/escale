// Package prom exports Escale's metrics in the Prometheus format, for
// operators, on a listener of its own that is off by default (US-04).
//
// The metrics are: the HTTP requests by method, route pattern and status,
// with their duration; the database connection pool; the Go runtime and the
// process (memory, goroutines, CPU, open files); and the running version.
// Every label value comes from a short, fixed list, and none holds personal
// data: routes are patterns, never paths.
package prom

import (
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// namespace prefixes the name of every metric Escale defines.
const namespace = "escale"

// maxConcurrentScrapes bounds the scrapes served at once. Prometheus sends
// one at a time; the bound keeps a flood of requests from piling up work.
const maxConcurrentScrapes = 3

// Metrics records the HTTP requests and serves every metric to Prometheus.
// It is safe for concurrent use.
type Metrics struct {
	registry  *prometheus.Registry
	requests  *prometheus.CounterVec
	durations *prometheus.HistogramVec
}

// NewMetrics creates the metrics in a registry of their own, so nothing
// else in the process can add to them.
//
// version is the running release, shown by escale_build_info. pool is the
// database connection pool. It returns the metrics, ready to record and to
// serve. It panics when two metrics share a name, a programming error.
func NewMetrics(version string, pool *pgxpool.Pool) *Metrics {
	m := &Metrics{
		registry: prometheus.NewRegistry(),
		requests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Namespace: namespace,
			Subsystem: "http",
			Name:      "requests_total",
			Help:      "HTTP requests answered, by method, route pattern and status.",
		}, []string{"method", "route", "status"}),
		durations: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Namespace: namespace,
			Subsystem: "http",
			Name:      "request_duration_seconds",
			Help:      "Time taken to answer HTTP requests, by method and route pattern.",
			Buckets:   prometheus.DefBuckets,
		}, []string{"method", "route"}),
	}
	buildInfo := prometheus.NewGauge(prometheus.GaugeOpts{
		Namespace:   namespace,
		Name:        "build_info",
		Help:        "Always 1; the version label names the running release.",
		ConstLabels: prometheus.Labels{"version": version},
	})
	buildInfo.Set(1)

	m.registry.MustRegister(
		m.requests,
		m.durations,
		buildInfo,
		newPoolCollector(pool),
		collectors.NewGoCollector(),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
	)
	return m
}

// ObserveRequest records one answered request.
//
// method is a standard HTTP method or "OTHER". route is the matched route
// pattern, or "unmatched". status is the status sent. duration is the time
// taken to answer.
func (m *Metrics) ObserveRequest(method, route string, status int, duration time.Duration) {
	m.requests.WithLabelValues(method, route, strconv.Itoa(status)).Inc()
	m.durations.WithLabelValues(method, route).Observe(duration.Seconds())
}

// Handler returns the handler of the metrics listener: GET /metrics answers
// with every metric in the Prometheus exposition format, and any other
// request gets a 404 or a 405.
//
// logger receives the errors met while gathering the metrics; the metrics
// that could be gathered are still served. It returns the handler.
func (m *Metrics) Handler(logger *slog.Logger) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{
		ErrorLog:            slog.NewLogLogger(logger.Handler(), slog.LevelError),
		ErrorHandling:       promhttp.ContinueOnError,
		MaxRequestsInFlight: maxConcurrentScrapes,
	}))
	return mux
}

// poolCollector reads the statistics of the database connection pool at
// each scrape, so the values are never stale.
type poolCollector struct {
	pool           *pgxpool.Pool
	connections    *prometheus.Desc
	maxConnections *prometheus.Desc
	acquires       *prometheus.Desc
	emptyAcquires  *prometheus.Desc
	acquireTime    *prometheus.Desc
}

// newPoolCollector describes the metrics of pool.
//
// pool is the connection pool to read. It returns the collector.
func newPoolCollector(pool *pgxpool.Pool) *poolCollector {
	name := func(metric string) string { return prometheus.BuildFQName(namespace, "db_pool", metric) }
	return &poolCollector{
		pool: pool,
		connections: prometheus.NewDesc(name("connections"),
			"Open database connections, by state: acquired by a request, idle, or opening.", []string{"state"}, nil),
		maxConnections: prometheus.NewDesc(name("max_connections"),
			"Most database connections the pool opens.", nil, nil),
		acquires: prometheus.NewDesc(name("acquires_total"),
			"Connections taken from the pool.", nil, nil),
		emptyAcquires: prometheus.NewDesc(name("empty_acquires_total"),
			"Connections taken from the pool after waiting, because none was idle: a sign that the pool is too small.", nil, nil),
		acquireTime: prometheus.NewDesc(name("acquire_seconds_total"),
			"Time spent taking connections from the pool, waits included.", nil, nil),
	}
}

// Describe sends the descriptions of the pool metrics to ch.
func (c *poolCollector) Describe(ch chan<- *prometheus.Desc) {
	ch <- c.connections
	ch <- c.maxConnections
	ch <- c.acquires
	ch <- c.emptyAcquires
	ch <- c.acquireTime
}

// Collect sends the current values of the pool metrics to ch.
func (c *poolCollector) Collect(ch chan<- prometheus.Metric) {
	stat := c.pool.Stat()
	ch <- prometheus.MustNewConstMetric(c.connections, prometheus.GaugeValue, float64(stat.AcquiredConns()), "acquired")
	ch <- prometheus.MustNewConstMetric(c.connections, prometheus.GaugeValue, float64(stat.IdleConns()), "idle")
	ch <- prometheus.MustNewConstMetric(c.connections, prometheus.GaugeValue, float64(stat.ConstructingConns()), "opening")
	ch <- prometheus.MustNewConstMetric(c.maxConnections, prometheus.GaugeValue, float64(stat.MaxConns()))
	ch <- prometheus.MustNewConstMetric(c.acquires, prometheus.CounterValue, float64(stat.AcquireCount()))
	ch <- prometheus.MustNewConstMetric(c.emptyAcquires, prometheus.CounterValue, float64(stat.EmptyAcquireCount()))
	ch <- prometheus.MustNewConstMetric(c.acquireTime, prometheus.CounterValue, stat.AcquireDuration().Seconds())
}
