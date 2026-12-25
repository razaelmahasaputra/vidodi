FROM golang:1.27-alpine AS builder
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o /out/vidodi .

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=builder /out/vidodi /usr/local/bin/vidodi
ENV PORT=10000
EXPOSE 10000
CMD ["vidodi", "-api"]
